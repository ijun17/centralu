import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fakeExe, linkNode, windowsSystemEnv } from '../packages/agent-host/src/fake-exe.test-helpers.js'
import { powershell } from '../packages/agent-host/src/os.js'

const STATE_MODULE = fileURLToPath(new URL('./fake-gh-state.cjs', import.meta.url))
const { readState, writeState } = createRequire(import.meta.url)(STATE_MODULE) as {
  readState: (path: string) => unknown
  writeState: (path: string, text: string) => void
}

const PROLOGUE = String.raw`const fs = require('node:fs')
const { readState, writeState } = require(${JSON.stringify(STATE_MODULE)})
const args = process.argv.slice(2)
const stdin = args.includes('--input') ? fs.readFileSync(0, 'utf8') : null
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify({ args, stdin }) + '\n')
const st = fs.existsSync(process.env.FAKE_GH_STATE) ? readState(process.env.FAKE_GH_STATE) : {}
const save = () => writeState(process.env.FAKE_GH_STATE, JSON.stringify(st))
`

const IN_PROCESS = new URL('./fake-gh-in-process.mjs', import.meta.url).href
const inProcessModule = (script: string) => `// Written by tooling/fake-gh.test-helpers.ts: the fake gh, answered in the board app's process
import { inProcessGh } from ${JSON.stringify(IN_PROCESS)}
export const gh = inProcessGh(${JSON.stringify(script)})
`

export type GhCall = { args: string[]; stdin: string | null }

const made = new Set<string>()

export function endLeftoverFakes(): number[] {
  if (process.platform !== 'win32' || made.size === 0) return []
  const roots = [...made].map((r) => `'${r.replaceAll("'", "''")}'`).join(',')
  const query = `$roots = @(${roots}); Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $c = $_.CommandLine; $c -and ($roots | Where-Object { $c.Contains($_) }) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; $_.ProcessId }`
  try {
    return execFileSync(powershell(), ['-NoProfile', '-NonInteractive', '-Command', query], { encoding: 'utf8', timeout: 60_000, windowsHide: true })
      .split(/\r?\n/)
      .filter(Boolean)
      .map(Number)
  } catch (e) {
    console.warn(`[test cleanup] could not look for leftover fake gh processes: ${(e as Error).message}`)
    return []
  }
}

export interface FakeGh {
  readonly bin: string
  readonly node: string
  readonly statePath: string
  readonly logPath: string
  env(extra?: Record<string, string>, more?: readonly string[]): Record<string, string>
  setState(state: unknown): void
  state<S = any>(): S
  patchState<S = any>(fn: (state: S) => void): void
  calls(): GhCall[]
  clearCalls(): void
}

export function fakeGh(root: string, answer: string, { inProcess = false }: { inProcess?: boolean } = {}): FakeGh {
  const bin = join(root, 'bin')
  const node = join(root, 'node')
  mkdirSync(bin, { recursive: true })
  linkNode(node)
  fakeExe(bin, 'gh', PROLOGUE + answer)
  made.add(bin)
  const programs = join(root, 'gh-in-process.mjs')
  if (inProcess) writeFileSync(programs, inProcessModule(PROLOGUE + answer))
  const statePath = join(root, 'gh-state.json')
  const logPath = join(root, 'gh.log')
  writeFileSync(logPath, '')
  const state = <S>(): S => readState(statePath) as S
  const write = (s: unknown) => writeState(statePath, JSON.stringify(s))
  return {
    bin,
    node,
    statePath,
    logPath,
    env: (extra = {}, more = []) => ({
      PATH: [bin, node, ...more].join(delimiter),
      HOME: root,
      ...windowsSystemEnv(),
      FAKE_GH_STATE: statePath,
      FAKE_GH_LOG: logPath,
      ...(inProcess ? { PROJECT_BOARD_FAKE_PROGRAMS: programs } : {}),
      ...extra,
    }),
    setState: write,
    state,
    patchState: (fn) => {
      const s = state()
      fn(s as never)
      write(s)
    },
    calls: () =>
      readFileSync(logPath, 'utf8')
        .split('\n')
        .flatMap((l) => {
          try {
            return l.trim() ? [JSON.parse(l) as GhCall] : []
          } catch {
            return []
          }
        }),
    clearCalls: () => writeFileSync(logPath, ''),
  }
}
