import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, win32 } from 'node:path'
import { familyOf } from './os.js'
import { findOnPath, wslDrives } from './os/rules.js'

type Env = Record<string, string | undefined>

export function fallbackDirs(
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
  home: string = homedir(),
): string[] {
  if (platform === 'win32') {
    const dirs: string[] = []
    if (env.APPDATA) dirs.push(win32.join(env.APPDATA, 'npm'))
    if (env.LOCALAPPDATA) dirs.push(win32.join(env.LOCALAPPDATA, 'pnpm'), win32.join(env.LOCALAPPDATA, 'Volta', 'bin'))
    const profile = env.USERPROFILE || home
    for (const sub of [['.local', 'bin'], ['.bun', 'bin'], ['.cargo', 'bin'], ['scoop', 'shims']]) {
      dirs.push(win32.join(profile, ...sub))
    }
    return dirs
  }
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/opt/local/bin',
    join(home, '.local/bin'),
    join(home, '.bun/bin'),
    join(home, '.volta/bin'),
    join(home, '.cargo/bin'),
    join(home, 'Library/pnpm'),
  ]
}

export const PROBE_TIMEOUT_MS = 5000
const MARK = '__CC_PATH__:'

export async function probeLoginShell(
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
  timeoutMs: number = PROBE_TIMEOUT_MS,
): Promise<string[]> {
  const shell = platform === 'win32' ? undefined : env.SHELL
  if (!shell || !existsSync(shell)) return []
  const detached: Pick<SpawnOptions, 'detached'> = { detached: true }
  const child: ChildProcess = spawn(shell, ['-ilc', `command -p echo; command -p echo "${MARK}$PATH"`], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...env, TERM: 'dumb', CI: '1' },
    ...detached,
  })
  return new Promise((resolve) => {
    let said = ''
    let answered = false
    const answer = (lines: string[]) => {
      const line = lines.map((l) => l.trim()).find((l) => l.startsWith(MARK))
      answered ||= line !== undefined
      if (line) resolve(foldersOf(line.slice(MARK.length)))
    }
    const giveUp = () => {
      answer(said.split('\n'))
      child.stdout?.destroy()
      resolve([])
    }
    const endGroup = () => {
      if (!child.pid || child.pid <= 1) return
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {}
    }
    const limit = setTimeout(() => {
      endGroup()
      setImmediate(giveUp)
    }, timeoutMs)
    const over = () => {
      clearTimeout(limit)
      process.off('exit', endGroup)
      giveUp()
    }
    const overOnceAnsweredAndGone = () => {
      if (answered && (child.exitCode !== null || child.signalCode !== null)) over()
    }
    process.on('exit', endGroup)
    child.stdout?.setEncoding('utf8').on('data', (text: string) => {
      said += text
      if (!answered) answer(said.split('\n').slice(0, -1))
      overOnceAnsweredAndGone()
    })
    child.once('error', over)
    child.once('close', over)
    child.once('exit', overOnceAnsweredAndGone)
  })
}

const foldersOf = (path: string): string[] => path.split(delimiter).filter(Boolean)

export type ToolPath = { path: string; source: 'shell' | 'fallback' | 'unchanged'; shell: string[] }

export async function ensureToolPath(askedByTheLauncher = ''): Promise<ToolPath> {
  const shell = askedByTheLauncher || process.platform === 'win32' ? foldersOf(askedByTheLauncher) : await probeLoginShell().catch(() => [])
  const current = foldersOf(process.env.PATH ?? '')
  const merged = [...new Set([...current, ...(shell.length > 0 ? shell : fallbackDirs().filter((p) => existsSync(p)))])]
  if (merged.length === current.length && merged.every((p, i) => p === current[i])) {
    return { path: process.env.PATH ?? '', source: 'unchanged', shell }
  }
  process.env.PATH = merged.join(delimiter)
  return { path: process.env.PATH, source: shell.length > 0 ? 'shell' : 'fallback', shell }
}

export function whichTool(
  name: string,
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = platform === 'win32' ? presentOnWindows : existsSync,
  read: (path: string) => string | null = readOrNull,
): string | null {
  const windowsDrives = platform === 'linux' ? wslDrives(read('/proc/sys/kernel/osrelease'), read('/etc/wsl.conf')) : null
  return findOnPath(name, env, familyOf(platform), exists, { windowsDrives })
}

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function presentOnWindows(path: string): boolean {
  if (existsSync(path)) return true
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}
