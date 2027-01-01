import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { ProjectFiles } from './project-files.js'
import { Store } from '../../dev-services/store.js'
import { plantedRepo, type PlantedRepo } from '../../dev-services/planted-repo.test-helpers.js'
import { removeTree } from '../../temp-dir.test-helpers.js'

const store = new Store()
afterAll(() => store.close())
const opened: { files: ProjectFiles; r: PlantedRepo }[] = []
afterEach(async () => {
  for (const { files, r } of opened.splice(0)) {
    files.forgetProject('p', r.dir)
    await removeTree(r.root)
  }
})

function project(trusted: boolean): { files: ProjectFiles; r: PlantedRepo } {
  const r = plantedRepo()
  const requireTrusted = (_p: string, boundary: string) => {
    if (!trusted) throw new Error(boundary)
  }
  const files = new ProjectFiles({ rootOf: () => r.dir, trusted: () => trusted, requireTrusted, session: () => undefined, store, emit: () => {} })
  opened.push({ files, r })
  return { files, r }
}

const READS: [string, (files: ProjectFiles, r: PlantedRepo) => Promise<unknown>][] = [
  ['the change list', (files) => files.gitStatusFiles('p')],
  ['a diff', (files) => files.gitDiff('p', 'a.txt')],
  ['a commit', (files, r) => files.gitCommitDetail('p', r.signed)],
  ['the ignored entries', (files) => files.gitIgnoredEntries('p')],
  ['the checkout dry run', (files) => files.gitCheckout('p', 'main', true)],
  ['the file tree', (files) => files.listDir('p', '')],
  ['@ search', (files) => files.workspace('p').search('new')],
]

describe("a project's workspace binds its trust (#407)", () => {
  it('has no git without it', () => {
    expect(project(false).files.workspace('p').git).toBeNull()
  })

  it.each(READS)('%s of a trusted project runs them', async (_name, read) => {
    const { files, r } = project(true)
    await read(files, r)
    expect(r.ran()).not.toEqual([])
  })

  it("a trusted project's stage and commit run its filter and hooks, as plain git does (B14)", async () => {
    const { files, r } = project(true)
    await files.gitStage('p', ['a.txt'])
    expect(await files.gitCommit('p', 'x')).toEqual({ ok: true })
    expect(r.ran()).toEqual(expect.arrayContaining(['clean', 'hook-reference-transaction']))
  })

  it.each([['switching its branch', (f) => f.gitCheckout('p', 'signed')], ['staging', (f) => f.gitStage('p', ['a.txt'])], ['committing', (f) => f.gitCommit('p', 'x')], ['pushing', (f) => f.gitPush('p')]] satisfies [string, (f: ProjectFiles) => Promise<unknown>][])('%s is refused without it', async (boundary, write) => {
    const { files, r } = project(false)
    await expect(write(files)).rejects.toThrow(boundary)
    expect(r.ran()).toEqual([])
  })
})
