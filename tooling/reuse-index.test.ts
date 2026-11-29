/**
 * docs/reuse-index.md lists the helpers the shared packages export (#2626), for a session to search before it writes one: it
 * has to be the one the code gives, or it sends sessions to helpers that are gone and hides the new ones.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
// @ts-expect-error — a plain .mjs script, so the board app can start it with Node alone
import { reuseIndex } from '../scripts/quality-reuse.mjs'

const root = join(import.meta.dirname, '..')
const read = (path: string) => {
  try {
    return readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n')
  } catch {
    return null
  }
}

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
      '| `fold` | `(text: string): string` | Folds a text. | a.ts |',
      '| `outer` | `<T>(x: T \\| null): T[]` |  | b.ts |',
      '| `twice` | `(n: number)` |  | a.ts |',
    ])
  })
})
