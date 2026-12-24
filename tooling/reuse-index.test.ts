import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { reuseIndex } from '../scripts/quality-reuse.mjs'
import { readText } from '../scripts/quality.mjs'

const root = join(import.meta.dirname, '..')
const read = readText(root) as (path: string) => string | null

describe('the reuse index', () => {
  it('is the one the shared packages give: pnpm quality --reuse-index writes it', () => {
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'packages'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)
    expect(read('docs/reuse-index.md')).toBe(reuseIndex(ts, files, read))
  })

  it('follows re-exports under the name they give, and lists functions only', () => {
    const files: Record<string, string> = {
      'packages/core/src/index.ts': "export * from './a.js'\nexport { inner as outer } from './b.js'\nexport type { T } from './c.js'\n",
      'packages/core/src/a.ts': '/** Folds a text. More words. */\nexport function fold(text: string): string {\n  return text\n}\nexport const LIMIT = 3\nexport const twice = (n: number) => n * 2\n',
      'packages/core/src/b.ts': 'export function inner<T>(x: T | null): T[] {\n  return x === null ? [] : [x]\n}\nexport function hidden() {\n  return 1\n}\n',
      'packages/core/src/c.ts': 'export function typeOnly() {\n  return 1\n}\n',
    }
    const text: string = reuseIndex(ts, Object.keys(files), (p: string) => files[p] ?? null)
    const core = text.slice(text.indexOf('## @cc/core'))
    expect(core.split('\n').filter((l) => l.startsWith('| `'))).toEqual([
      '| `fold` | `(text: string): string` | a.ts |',
      '| `outer` | `<T>(x: T \\| null): T[]` | b.ts |',
      '| `twice` | `(n: number)` | a.ts |',
    ])
  })

  it("names what agent-host's OS layer offers, one row for a file and one for a part of the port, without its tests (#2972)", () => {
    const files: Record<string, string> = {
      'packages/agent-host/src/os.ts': "export { pidAlive } from './os/kill-tree.js'\nexport function hasPs(): boolean {\n  return true\n}\n",
      'packages/agent-host/src/os/kill-tree.ts': 'export function pidAlive(pid: number): boolean {\n  return pid > 0\n}\nexport const killTree = () => {}\nfunction own() {}\n',
      'packages/agent-host/src/os/port.ts': 'export interface OsProcesses {\n  run(a: string): void\n  run(a: number): void\n  alive(pid: number): boolean\n  readonly pid: number\n}\nexport interface Os {\n  readonly processes: OsProcesses\n  readonly traits: OsTraits\n}\n',
      'packages/agent-host/src/os/rules.ts': 'export type OsTraits = {\n  readonly hasPs: boolean\n}\n',
      'packages/agent-host/src/env-path.ts': 'export function whichTool() {}\n',
      'packages/agent-host/src/os/stop-bounds.ts': 'export const STOP_MS = 5\n',
      'packages/agent-host/src/os/kill-tree.test-helpers.ts': 'export function useWarmTable() {}\n',
      'packages/agent-host/src/sessions/wire.ts': 'export function wire() {}\n',
    }
    const text: string = reuseIndex(ts, Object.keys(files), (p: string) => files[p] ?? null)
    expect(text.slice(text.indexOf("## agent-host's OS layer")).split('\n').filter((l) => l.includes('| `'))).toEqual([
      '| env-path.ts | `whichTool` |',
      '| os.ts | `hasPs`, `pidAlive` |',
      '| os/kill-tree.ts | `killTree`, `pidAlive` |',
      '| `Os.processes` | `alive`, `pid`, `run` |',
      '| `Os.traits` | `hasPs` |',
    ])
  })
})
