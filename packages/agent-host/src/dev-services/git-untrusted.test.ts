import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitCommitDetail, gitDiff, gitIgnoredEntries, gitLog, gitStatusFiles, gitSummary } from './git.js'
import { gitCheckout } from './git-write.js'
import { gitFetchBranch, gitWorktreeAdd, gitWorktreeDirty, UNTRUSTED_NO_FETCH } from './git-worktree.js'
import { boundGit, gitArgv, type GitIn } from './git-exec.js'
import { listDir } from './fs.js'
import { invalidateFileIndex, searchFiles } from './file-search.js'
import { plantedRepo, type PlantedRepo } from './planted-repo.test-helpers.js'
import { removeTree } from '../temp-dir.test-helpers.js'

/**
 * Before a project is trusted, no git read runs a program the repository chose (#407).
 *
 * Every read the host makes on a project is run, as an untrusted project's workspace binds it (`boundGit`), against a copied
 * repository with hooks, filters, textconv, an external diff, fsmonitor and gpg planted in its `.git`, and must leave no marker.
 * The same read for a trusted project is the control: it shows the fixture really does reach those
 * programs through that read, so "nothing ran" is a finding and not a fixture that never fires.
 */

const roots: string[] = []
afterEach(async () => {
  for (const r of roots.splice(0)) await removeTree(r)
  invalidateFileIndex()
})

function repo(opts: { processFilter?: boolean } = {}): PlantedRepo {
  const r = plantedRepo(opts)
  roots.push(r.root)
  return r
}

const at = (r: PlantedRepo, trusted: boolean): GitIn => boundGit(r.dir, trusted)

type Read = {
  name: string
  read: (r: PlantedRepo, g: GitIn) => Promise<unknown>
  /** What the read still has to answer before trust: the locks must not cost it its result */
  answers: (result: unknown) => void
  /** Planted programs this read reaches for a trusted project */
  trustedRuns: string[]
}

const READS: Read[] = [
  {
    name: 'gitSummary (projects.list, projects.gitStatus)',
    read: (_r, g) => gitSummary(g),
    answers: (s) => expect(s).toMatchObject({ isRepo: true, branch: 'main', changedFiles: 2 }),
    // Never takes the optional index lock, trusted or not (`streamGit`): the refreshed index is not
    // written, so the hook that follows a write has nothing to follow
    trustedRuns: ['clean', 'fsmonitor'],
  },
  {
    name: 'gitStatusFiles (git.status)',
    read: (_r, g) => gitStatusFiles(g),
    answers: (files) =>
      expect(files).toEqual([
        { path: 'a.txt', staged: false, status: 'M' },
        { path: 'new.txt', staged: false, status: '?' },
      ]),
    trustedRuns: ['clean', 'fsmonitor', 'hook-post-index-change'],
  },
  {
    name: 'the file tree (check-ignore)',
    read: (_r, g) => listDir(g, ''),
    answers: (entries) => expect(entries).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'ignored.log', ignored: true })])),
    trustedRuns: ['fsmonitor'],
  },
  {
    name: 'file search (ls-files --others)',
    read: (_r, g) => searchFiles(g, 'new', 20),
    answers: (hits) => expect(hits).toEqual(expect.arrayContaining([{ path: 'new.txt', name: 'new.txt' }])),
    trustedRuns: ['fsmonitor'],
  },
  {
    name: 'ignored entries (ls-files --ignored)',
    read: (_r, g) => gitIgnoredEntries(g, 50),
    answers: (entries) => expect(entries).toEqual([expect.objectContaining({ path: 'ignored.log' })]),
    trustedRuns: ['fsmonitor'],
  },
  {
    name: 'git.diff of a tracked file',
    read: (_r, g) => gitDiff(g, 'a.txt'),
    answers: (d) => expect((d as { diff: string }).diff).toContain('+changed in the copy'),
    trustedRuns: ['clean', 'fsmonitor', 'smudge', 'textconv'],
  },
  {
    name: 'git.diff of an untracked file (--no-index)',
    read: (_r, g) => gitDiff(g, 'new.txt'),
    answers: (d) => expect((d as { diff: string }).diff).toContain('+untracked'),
    trustedRuns: ['textconv'],
  },
  {
    name: 'git.commitDetail (show)',
    read: (r, g) => gitCommitDetail(g, r.signed),
    answers: (d) => expect(d).toMatchObject({ files: ['a.txt'], diff: expect.stringContaining('+signed') }),
    trustedRuns: ['gpg', 'smudge', 'textconv'],
  },
  {
    name: 'git.log',
    read: (r) => gitLog(r.dir),
    answers: (commits) => expect((commits as { subject: string }[]).map((c) => c.subject)).toEqual(['batch', 'signed', 'init']),
    trustedRuns: [],
  },
  {
    name: 'the checkout dry run',
    read: (_r, g) => gitCheckout(g, 'main', { dryRun: true }),
    answers: (c) => expect(c).toEqual({ ok: false, conflicts: ['a.txt'] }),
    trustedRuns: ['fsmonitor'],
  },
  {
    name: 'the worktree dirty check',
    read: (_r, g) => gitWorktreeDirty(g),
    answers: (w) => expect(w).toEqual({ dirty: true, changedFiles: 2 }),
    trustedRuns: ['fsmonitor'],
  },
]

describe('git reads before trust run none of the repository’s programs (#407)', () => {
  it.each(READS)('$name', async ({ read, answers }) => {
    const r = repo()
    answers(await read(r, at(r, false)))
    expect(r.ran()).toEqual([])
  })

  /*
   * The control. A trusted project keeps plain git's behaviour (fsmonitor stays on for the checkout
   * dry run and the worktree dirty check, which can take long on a large repository without it).
   * git.log is the exception: it runs locked for every project, and the signature check it skips
   * would only have printed into output this parser does not read.
   */
  it.each(READS.filter((r) => r.trustedRuns.length > 0))('$name, trusted, still runs them', async ({ read, trustedRuns }) => {
    const r = repo()
    await read(r, at(r, true))
    expect(r.ran()).toEqual(expect.arrayContaining(trustedRuns))
  })

  it('a long-running filter process does not start before trust, and does after', async () => {
    const r = repo({ processFilter: true })
    await gitStatusFiles(at(r, false))
    expect(r.ran()).toEqual([])
    await gitStatusFiles(at(r, true)).catch(() => [])
    expect(r.ran()).toContain('process')
  })

  it('git.log reaches gpg.program in this fixture when nothing locks it', () => {
    const r = repo()
    execFileSync('git', ['log', '-n3', '--pretty=format:%H'], { cwd: r.dir })
    expect(r.ran()).toEqual(['gpg'])
  })
})

describe('worktrees before trust (#407)', () => {
  it('refuses to create one, running nothing and leaving no branch behind', async () => {
    const r = repo()
    const path = join(r.root, 'wt')
    await expect(gitWorktreeAdd(at(r, false), path, 'centralu/untrusted')).rejects.toThrow(/trusted project/)
    expect(r.ran()).toEqual([])
    expect(existsSync(path)).toBe(false)
    expect(execFileSync('git', ['branch', '--list', 'centralu/untrusted'], { cwd: r.dir, encoding: 'utf8' })).toBe('')
  })

  it('a trusted project checks out as plain git does, hooks and filters included', async () => {
    const r = repo()
    const path = join(r.root, 'wt')
    await gitWorktreeAdd(at(r, true), path, 'centralu/trusted')
    expect(existsSync(join(path, 'a.txt'))).toBe(true)
    expect(r.ran()).toEqual(expect.arrayContaining(['hook-post-checkout', 'hook-reference-transaction', 'smudge']))
  })

  it("fetches nothing for an untrusted project's worktree: a fetch runs the repository's network settings", async () => {
    const r = repo()
    expect(await gitFetchBranch(at(r, false), 'origin', 'main')).toEqual({ why: UNTRUSTED_NO_FETCH })
    expect(r.ran()).toEqual([])
  })
})

describe('the worktree dirty check before trust (#407)', () => {
  /*
   * Before trust, status does not descend into a submodule (its own config could name a filter
   * that was not turned off), so the check that guards a forced removal cannot see work inside one.
   * A submodule then counts as a change: removal asks first rather than guessing.
   */
  it('counts a submodule as a change, since it cannot look inside', async () => {
    const d = mkdtempSync(join(tmpdir(), 'cc-gitlink-'))
    roots.push(d)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: d, encoding: 'utf8' })
    git('init', '-q', '-b', 'main')
    writeFileSync(join(d, 'a.txt'), 'a\n')
    git('add', 'a.txt')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init')
    const sha = git('rev-parse', 'HEAD').trim()
    git('update-index', '--add', '--cacheinfo', `160000,${sha},nested`)
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'gitlink')

    expect((await gitSummary(d)).changedFiles).toBe(0)
    expect(await gitWorktreeDirty(d)).toEqual({ dirty: true, changedFiles: 1 })
  })
})

describe('filter drivers git cannot be told to turn off (#407)', () => {
  it('refuses the read instead of letting the driver through', async () => {
    const d = mkdtempSync(join(tmpdir(), 'cc-filter-name-'))
    roots.push(d)
    execFileSync('git', ['init', '-q'], { cwd: d })
    // `-c filter.a=b.clean=` would be split at the first `=`, so this driver cannot be named there
    execFileSync('git', ['config', 'filter.a=b.clean', 'cat'], { cwd: d })
    await expect(gitArgv(d, ['status'])).rejects.toThrow(/cannot be turned off/)
  })
})
