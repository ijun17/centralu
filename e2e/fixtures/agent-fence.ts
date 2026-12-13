import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'

/*
 * What keeps perf-memory's host from starting anything real (#2792 step C), even on a copy of a person's store where a
 * row the scrub missed asks it to: every program the host starts by name (each shipped adapter's CLI, git, gh and ssh)
 * is a stub first on its PATH, which writes down that it was started and exits 1. Taking the real ones off PATH is not
 * enough: the Claude Agent SDK starts its own bundled `claude` when it is given no path, and the host gives it the one
 * it finds on PATH, here the stub. The login shell the host asks for the person's PATH answers with this one, and
 * HOME, APPDATA, LOCALAPPDATA and USERPROFILE are the run's own, so no installer's folder is added to it.
 */

/** Every name the host starts a program by: the adapters' CLIs (adapters/registry.ts, with Antigravity's two), git, gh and ssh */
export const STUBBED = ['claude', 'codex', 'opencode', 'grok', 'agy', 'antigravity', 'git', 'gh', 'ssh'] as const

/** A start the stubs wrote down */
export type StubStart = { name: string; argv: string[] }

export type AgentFence = {
  /** The variables the host starts with on top of the run's own (`fencedEnv`) */
  env: Record<string, string>
  /** Where each start is written down, one file per start: `<name>-<pid>.args`, its arguments one per line */
  starts: string
}

/** Variables that would sign a CLI in or lead the host to the person's own keeper, hub or window */
const DROPPED = /^(ANTHROPIC_|CLAUDE_|OPENAI_|CODEX_|XAI_|GROK_|GEMINI_|GOOGLE_|OPENCODE_|CC_KEEPER|CC_SERVE|CC_STARTED_BY|CC_HOST_|SSH_AUTH_SOCK$|GH_|GITHUB_|AWS_)|_API_KEY$|_TOKEN$/i

/** A stub for `name` in `bin`: a shell script, which needs no Node and no program on PATH; on Windows a `.cmd` */
function stub(bin: string, starts: string, name: string): void {
  if (process.platform === 'win32') {
    // One line of arguments as cmd received them: Windows hands a program its command line whole
    writeFileSync(join(bin, `${name}.cmd`), `@echo off\r\necho %*> "${join(starts, name)}-%RANDOM%%RANDOM%.args"\r\necho perf-memory: ${name} is a stub here 1>&2\r\nexit /b 1\r\n`)
    return
  }
  const file = join(bin, name)
  writeFileSync(file, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${join(starts, name)}-$$.args"\necho "perf-memory: ${name} is a stub here" >&2\nexit 1\n`)
  chmodSync(file, 0o755)
}

/** The stubs and the variables that put them in the host's way, in `dir` */
export function agentFence(dir: string, home: string): AgentFence {
  const bin = join(dir, 'bin')
  const starts = join(dir, 'starts')
  mkdirSync(bin, { recursive: true })
  mkdirSync(starts, { recursive: true })
  for (const name of STUBBED) stub(bin, starts, name)
  // An app's server is `node` by name (e2e/fixtures/board-app.ts); on Windows its folder holds npm's own programs, no agent's
  if (process.platform === 'win32') {
    const system = process.env.SystemRoot ?? 'C:\\Windows'
    const path = [bin, dirname(process.execPath), join(system, 'System32'), system].join(delimiter)
    const profile = join(home, 'profile')
    for (const d of ['AppData/Roaming', 'AppData/Local']) mkdirSync(join(profile, d), { recursive: true })
    return { env: { PATH: path, USERPROFILE: profile, APPDATA: join(profile, 'AppData/Roaming'), LOCALAPPDATA: join(profile, 'AppData/Local'), CC_FOLDER_MOVE: 'dry-run' }, starts }
  }
  if (!existsSync(join(bin, 'node'))) symlinkSync(process.execPath, join(bin, 'node'))
  const path = [bin, '/usr/bin', '/bin'].join(delimiter)
  const shell = join(dir, 'login-shell')
  writeFileSync(shell, `#!/bin/sh\necho "__CC_PATH__:${path}"\n`)
  chmodSync(shell, 0o755)
  return { env: { PATH: path, SHELL: shell, CC_FOLDER_MOVE: 'dry-run' }, starts }
}

/** `base` without what `DROPPED` names and without its PATH, however Windows spelled it, then the fence's variables */
export function fencedEnv(base: NodeJS.ProcessEnv, fence: AgentFence): NodeJS.ProcessEnv {
  const kept = Object.entries(base).filter(([k]) => k.toUpperCase() !== 'PATH' && !DROPPED.test(k))
  return { ...Object.fromEntries(kept), ...fence.env }
}

/** What the stubs were asked to start so far */
export function stubStarts(fence: AgentFence): StubStart[] {
  return readdirSync(fence.starts).map((f) => {
    const text = readFileSync(join(fence.starts, f), 'utf8').trimEnd()
    const argv = process.platform === 'win32' ? text.split(/\s+/) : text.split('\n')
    return { name: f.slice(0, f.lastIndexOf('-')), argv: text === '' ? [] : argv }
  })
}
