import { spawnSync, type SpawnOptions } from 'node:child_process'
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

const PROBE_TIMEOUT_MS = 3000

export function probeLoginShell(
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
  timeoutMs: number = PROBE_TIMEOUT_MS,
): string[] {
  if (platform === 'win32') return []
  const shell = env.SHELL
  if (!shell || !existsSync(shell)) return []
  const detached: Pick<SpawnOptions, 'detached'> = { detached: true }
  const r = spawnSync(shell, ['-ilc', 'command -p echo; command -p echo "__CC_PATH__:$PATH"'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...env, TERM: 'dumb', CI: '1' },
    ...detached,
  })
  if (r.error && r.pid > 1) {
    try {
      process.kill(-r.pid, 'SIGKILL')
    } catch {}
  }
  const line = (r.stdout ?? '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith('__CC_PATH__:'))
  return line ? foldersOf(line.slice('__CC_PATH__:'.length)) : []
}

const foldersOf = (path: string): string[] => path.split(delimiter).filter(Boolean)

let cachedShellPath: string[] | null = null

export function __resetToolPathCache(): void {
  cachedShellPath = null
}

export function ensureToolPath(askedByTheLauncher = ''): { path: string; source: 'shell' | 'fallback' | 'unchanged' } {
  const current = foldersOf(process.env.PATH ?? '')

  cachedShellPath ??= askedByTheLauncher ? foldersOf(askedByTheLauncher) : probeLoginShell()
  const fromShell = cachedShellPath
  const source = fromShell.length > 0 ? 'shell' : 'fallback'
  const candidates = fromShell.length > 0 ? fromShell : fallbackDirs().filter((p) => existsSync(p))

  const merged = [...new Set([...current, ...candidates])]
  if (merged.length === current.length && merged.every((p, i) => p === current[i])) {
    return { path: process.env.PATH ?? '', source: 'unchanged' }
  }

  process.env.PATH = merged.join(delimiter)
  return { path: process.env.PATH, source }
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
