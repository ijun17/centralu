/**
 * tooling/modules.js places every code file of the host in one module (docs/architecture.md §2): a file a change adds to an
 * old folder, or one main added before a rebase, fails here until its line is written.
 */
import { execFileSync } from 'node:child_process'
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

  it('put the kernel at its 22 small files, which every layer uses', () => {
    expect(tracked.filter((f) => !isTest(f) && MAP.moduleOf(f) === 'base/kernel')).toHaveLength(22)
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
