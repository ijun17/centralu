import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'

export const STUBBED = ['claude', 'codex', 'opencode', 'grok', 'agy', 'antigravity', 'git', 'gh', 'ssh'] as const

export type StubStart = { name: string; argv: string[] }

export type AgentFence = {
  env: Record<string, string>
  starts: string
}

const DROPPED = /^(ANTHROPIC_|CLAUDE_|OPENAI_|CODEX_|XAI_|GROK_|GEMINI_|GOOGLE_|OPENCODE_|CC_KEEPER|CC_SERVE|CC_STARTED_BY|CC_HOST_|SSH_AUTH_SOCK$|GH_|GITHUB_|AWS_)|_API_KEY$|_TOKEN$/i

function stub(bin: string, starts: string, name: string): void {
  if (process.platform === 'win32') {
    writeFileSync(join(bin, `${name}.cmd`), `@echo off\r\necho %*> "${join(starts, name)}-%RANDOM%%RANDOM%.args"\r\necho perf-memory: ${name} is a stub here 1>&2\r\nexit /b 1\r\n`)
    return
  }
  const file = join(bin, name)
  writeFileSync(file, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${join(starts, name)}-$$.args"\necho "perf-memory: ${name} is a stub here" >&2\nexit 1\n`)
  chmodSync(file, 0o755)
}

export function agentFence(dir: string, home: string): AgentFence {
  const bin = join(dir, 'bin')
  const starts = join(dir, 'starts')
  mkdirSync(bin, { recursive: true })
  mkdirSync(starts, { recursive: true })
  for (const name of STUBBED) stub(bin, starts, name)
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

export function fencedEnv(base: NodeJS.ProcessEnv, fence: AgentFence): NodeJS.ProcessEnv {
  const kept = Object.entries(base).filter(([k]) => k.toUpperCase() !== 'PATH' && !DROPPED.test(k))
  return { ...Object.fromEntries(kept), ...fence.env }
}

export function stubStarts(fence: AgentFence): StubStart[] {
  return readdirSync(fence.starts).map((f) => {
    const text = readFileSync(join(fence.starts, f), 'utf8').trimEnd()
    const argv = process.platform === 'win32' ? text.split(/\s+/) : text.split('\n')
    return { name: f.slice(0, f.lastIndexOf('-')), argv: text === '' ? [] : argv }
  })
}
