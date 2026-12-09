/**
 * tooling/modules.js places every code file of the host in one module (docs/architecture.md §2): a file a change adds to an
 * old folder, or one main added before a rebase, fails here until its line is written.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { HOST, MAP, MODULES, foldersOf, isHostCode, isTest, moduleMap } from './modules.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const tracked = execFileSync('git', ['ls-files', '-z', HOST], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(isHostCode)

describe('the host modules', () => {
  it('hold every code file of the host', () => {
    expect(tracked.filter((f) => !isTest(f) && MAP.moduleOf(f) === null)).toEqual([])
    expect(tracked.length).toBeGreaterThan(500)
  })

  it('name only files that are there, each once, and each folder in one module', () => {
    const named = MODULES.flatMap((m) => m.files ?? [])
    expect(named.filter((f) => !tracked.includes(HOST + f))).toEqual([])
    expect(named.filter((f, i) => named.indexOf(f) !== i)).toEqual([])
    const folders = MODULES.flatMap(foldersOf)
    expect(folders.filter((f, i) => folders.indexOf(f) !== i)).toEqual([])
  })

  it('put the kernel at its 23 small files, which every layer uses', () => {
    expect(tracked.filter((f) => !isTest(f) && MAP.moduleOf(f) === 'base/kernel')).toHaveLength(23)
  })
})

/** A module's wire as its front door offers it: in index.ts, or in the file index.ts passes it on from */
function wireOf(home: string): string | null {
  const door = readFileSync(join(ROOT, HOST, home, 'index.ts'), 'utf8')
  const from = /export \{ wire \} from '\.\/(.+)\.js'/.exec(door)?.[1]
  const text = from ? readFileSync(join(ROOT, HOST, home, `${from}.ts`), 'utf8') : door
  return /export function wire(?:<[^>]*>)?\(([^)]*)\)/.exec(text)?.[1] ?? null
}

describe("each module's wire", () => {
  // The assembly builds a module with what its port declares (W3): a wire that took a class or another module's inside would hide a coupling
  it('takes nothing, or one argument of a type its port.ts names', () => {
    const doors = MODULES.flatMap(({ id, home, open }) => (home && !open && existsSync(join(ROOT, HOST, home, 'index.ts')) ? [{ id, home }] : []))
    expect(doors.length).toBeGreaterThan(15)
    const off = doors.flatMap((m) => {
      const params = wireOf(m.home)
      if (params === null) return [`${m.id}: no wire`]
      if (params.trim() === '') return []
      const type = /^\w+: (\w+)(?:<\w+>)?$/.exec(params.trim())?.[1]
      const port = readFileSync(join(ROOT, HOST, m.home, 'port.ts'), 'utf8')
      const named = type !== undefined && (new RegExp(`export type ${type}\\b`).test(port) || new RegExp(`export type \\{[^}]*\\b${type}\\b[^}]*\\}`).test(port))
      return named ? [] : [`${m.id}: wire(${params})`]
    })
    expect(off).toEqual([])
  })
})

describe('moduleOf', () => {
  const map = moduleMap({ modules: [{ id: 'a', home: 'src/a/', files: ['src/loose.ts'] }, { id: 'a/x', home: 'src/a/x/' }, { id: 'b', home: 'src/b/', files: ['src/a/b-here.ts'] }] })
  const of = (p: string) => map.moduleOf(HOST + p)

  it('takes a named file before any folder, and the longest folder before a shorter one', () => {
    expect([of('src/loose.ts'), of('src/a/b-here.ts'), of('src/a/x/f.ts'), of('src/a/f.ts')]).toEqual(['a', 'b', 'a/x', 'a'])
  })

  it("puts a test and a test helper in the module of the file they are named after, else of their folder", () => {
    expect([of('src/a/b-here.test.ts'), of('src/a/b-here.test-helpers.ts'), of('src/loose.test.ts'), of('src/a/b-here-more.test.ts')]).toEqual(['b', 'b', 'a', 'a'])
  })

  it('places nothing outside the host code, or in no module', () => {
    expect([of('src/c/f.ts'), of('src/a/f.d.ts'), of('src/a/data.json'), map.moduleOf('packages/ui/src/a/f.ts')]).toEqual([null, null, null, null])
  })
})
