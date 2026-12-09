import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { ProjectFiles } from './project-files.js'
import { Store } from '../../dev-services/store.js'
import { plantedRepo, type PlantedRepo } from '../../dev-services/planted-repo.test-helpers.js'
import { removeTree } from '../../temp-dir.test-helpers.js'

/*
 * A project's workspace binds the project's trust (#407): the git panel, the file tree and `@` search read through it, so
 * an untrusted project's reads run none of the programs planted in its `.git` and a trusted one's run them (the control,
 * which shows each read reaches them). The writes the person asks for run as plain git does, trusted or not (B14).
 */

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
  const files = new ProjectFiles({ rootOf: () => r.dir, trusted: () => trusted, session: () => undefined, store, emit: () => {} })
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
  it.each(READS)('%s of an untrusted project runs none of its programs', async (_name, read) => {
    const { files, r } = project(false)
    await read(files, r)
    expect(r.ran()).toEqual([])
  })

  it.each(READS)('%s of a trusted project runs them', async (_name, read) => {
    const { files, r } = project(true)
    await read(files, r)
    expect(r.ran()).not.toEqual([])
  })

  it("an untrusted project's stage and commit run its filter and hooks, as plain git does (B14)", async () => {
    const { files, r } = project(false)
    await files.gitStage('p', ['a.txt'])
    expect(await files.gitCommit('p', 'x')).toEqual({ ok: true })
    expect(r.ran()).toEqual(expect.arrayContaining(['clean', 'hook-reference-transaction']))
  })
})
