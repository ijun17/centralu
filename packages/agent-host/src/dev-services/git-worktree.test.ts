import { describe, expect, it, beforeAll, beforeEach, afterAll, afterEach } from 'vitest'
import { chmodSync, cpSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fixtureGit, removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { gitSummary } from './git.js'
import { gitWorkOutOfStatus } from './git-hidden-work.js'
import { gitBranchMerged, gitFetchBranch, gitOwnerOf, gitRemoteTips, gitUnpublishedCommits, gitWorktreeAdd, gitWorktreeDirty, gitWorktreeList, gitWorktreeRemove, resolveForkBase } from './git-worktree.js'
import { canonicalKey } from './path-guard.js'
import { boundGit } from './git-exec.js'
import { plantedRepo } from './planted-repo.test-helpers.js'
import { gitSilentOn, SILENT } from './silent-git.test-helpers.js'

let repo = ''
let root = ''

let template = ''
beforeAll(() => {
  template = tempRoot('cc-wt-template-')
  fixtureGit(template, ['init', '-q', '-b', 'main'])
  writeFileSync(join(template, 'a.txt'), 'hello\n')
  fixtureGit(template, ['add', '.'])
  fixtureGit(template, ['commit', '-qm', 'init'])
})
afterAll(() => removeTree(template))

beforeEach(() => {
  root = tempRoot('cc-wt-')
  repo = join(root, 'repo')
  cpSync(template, repo, { recursive: true })
})

afterEach(() => removeTree(root))

describe('worktrees', () => {
  it('creates one outside the repository, with a branch different from the original', async () => {
    const path = join(root, 'outside', 'session-1')
    const wt = await gitWorktreeAdd(boundGit(repo), path, 'centralu/abc12345')

    expect(wt).toEqual({ path, branch: 'centralu/abc12345' })
    expect(existsSync(join(path, 'a.txt'))).toBe(true)
    expect((await gitSummary(boundGit(repo))).branch).toBe('main')
    expect((await gitSummary(boundGit(path))).branch).toBe('centralu/abc12345')
  })

  it('is checked out as plain git does it, hooks and filters included', async () => {
    const planted = plantedRepo()
    try {
      await gitWorktreeAdd(boundGit(planted.dir), join(planted.root, 'wt'), 'centralu/planted')
      expect(planted.ran()).toEqual(expect.arrayContaining(['hook-post-checkout', 'hook-reference-transaction', 'smudge']))
    } finally {
      await removeTree(planted.root)
    }
  })

  it('editing one side never disturbs the other (the point of this feature)', async () => {
    const path = join(root, 'outside', 'session-2')
    await gitWorktreeAdd(boundGit(repo), path, 'centralu/wt2')
    writeFileSync(join(path, 'a.txt'), 'fixed in the worktree\n')

    expect((await gitWorktreeDirty(boundGit(path))).dirty).toBe(true)
    expect((await gitWorktreeDirty(boundGit(repo))).dirty).toBe(false)
  })

  it('removal takes a worktree with uncommitted changes too: the caller has saved them or the person chose to lose them', async () => {
    const path = join(root, 'outside', 'session-3')
    await gitWorktreeAdd(boundGit(repo), path, 'centralu/wt3')
    writeFileSync(join(path, 'a.txt'), 'not committed yet\n')

    await gitWorktreeRemove(boundGit(repo), path)
    expect(existsSync(path)).toBe(false)
  })

  it('cannot create two worktrees with the same branch name', async () => {
    const a = join(root, 'outside', 'a')
    const b = join(root, 'outside', 'b')
    await gitWorktreeAdd(boundGit(repo), a, 'centralu/dup')
    await expect(gitWorktreeAdd(boundGit(repo), b, 'centralu/dup')).rejects.toThrow()
  })

  it('only what is registered shows up in the list (and disappears once removed)', async () => {
    const path = join(root, 'outside', 'listed')
    await gitWorktreeAdd(boundGit(repo), path, 'centralu/listed')

    const before = await gitWorktreeList(boundGit(repo))
    expect(before.map((w) => w.branch)).toContain('centralu/listed')

    await gitWorktreeRemove(boundGit(repo), path)
    const after = await gitWorktreeList(boundGit(repo))
    expect(after.map((w) => w.branch)).not.toContain('centralu/listed')
  })

  it('the list comes back empty, not thrown, when this is not a git repository', async () => {
    expect(await gitWorktreeList(boundGit(root))).toEqual([])
  })
})

describe('the repository a worktree belongs to (#3445)', () => {
  const path = () => join(root, 'trees', 'one')
  const added = (from: string) => (fixtureGit(from, ['worktree', 'add', '-q', '-b', 'one', path()]), path())
  const commitIn = (dir: string) => (writeFileSync(join(dir, 'b.txt'), 'b\n'), fixtureGit(dir, ['add', '.']), fixtureGit(dir, ['commit', '-qm', 'b']))

  const repositories: [string, () => string][] = [
    ['an ordinary one', () => repo],
    ['a bare one', () => (fixtureGit(root, ['clone', '-q', '--bare', repo, 'bare.git']), join(root, 'bare.git'))],
    ['a submodule', () => {
      fixtureGit(root, ['init', '-q', '-b', 'main', 'super'])
      fixtureGit(join(root, 'super'), ['-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', repo, 'sub'])
      return join(root, 'super', 'sub')
    }],
  ]
  it.each(repositories)('is asked through its worktree, tells what is merged, and removes it: %s', async (_kind, made) => {
    const from = made()
    const wt = added(from)
    const base = fixtureGit(wt, ['rev-parse', 'HEAD']).trim()
    const owner = (await gitOwnerOf(boundGit(wt)))!
    expect(canonicalKey(owner)).not.toBe(canonicalKey(wt))
    commitIn(wt)
    expect(await gitBranchMerged(boundGit(owner), 'one', base)).toBe(false)
    fixtureGit(from, ['push', '-q', '.', 'one:release'])
    expect(await gitBranchMerged(boundGit(owner), 'one', base, 'release')).toBe(true)
    await gitWorktreeRemove(boundGit(owner), wt)
    expect(existsSync(wt)).toBe(false)
    expect((await gitWorktreeList(boundGit(from))).filter((w) => !w.main)).toEqual([])
  })

  it('is unknown for a worktree without its .git, also inside another repository, and for one whose repository is gone', async () => {
    const wt = added(repo)
    rmSync(join(wt, '.git'))
    fixtureGit(root, ['init', '-q'])
    expect(await gitOwnerOf(boundGit(wt))).toBeNull()
    expect(await gitOwnerOf(boundGit(join(root, 'nowhere')))).toBeNull()
    const other = join(root, 'trees', 'two')
    fixtureGit(repo, ['worktree', 'add', '-q', '-b', 'two', other])
    await removeTree(repo)
    expect(await gitOwnerOf(boundGit(other))).toBeNull()
  })
})

describe('removing a worktree (#1655, #1560)', () => {
  const listed = async (path: string) => (await gitWorktreeList(boundGit(repo))).some((w) => canonicalKey(w.path) === canonicalKey(path))
  const install = (path: string, outside: string) => {
    let deep = join(path, 'node_modules', '.pnpm')
    for (let i = 0; i < 12; i++) deep = join(deep, `segment-${i}-abcdefghijklmnopqrst`)
    mkdirSync(deep, { recursive: true })
    writeFileSync(join(deep, 'index.js'), 'x')
    expect(deep.length).toBeGreaterThan(260)
    symlinkSync(join(path, 'node_modules', '.pnpm', 'segment-0-abcdefghijklmnopqrst'), join(path, 'node_modules', 'inside'), 'junction')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'keep.txt'), 'not the worktree\'s')
    symlinkSync(outside, join(path, 'node_modules', 'away'), 'junction')
  }

  it('removes a worktree with paths past 260 characters, and never what a junction in it leads to', async () => {
    const path = join(root, 'worktrees', 'p', 'session-long')
    const outside = join(root, 'outside')
    await gitWorktreeAdd(boundGit(repo), path, 'centralu/long')
    install(path, outside)

    await gitWorktreeRemove(boundGit(repo), path)
    expect(existsSync(path)).toBe(false)
    expect(await listed(path)).toBe(false)
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true)
  })

  it('finishes a removal git left part way: a folder git no longer lists, without its .git', async () => {
    const path = join(root, 'worktrees', 'p', 'session-left')
    await gitWorktreeAdd(boundGit(repo), path, 'centralu/left')
    install(path, join(root, 'outside'))
    rmSync(join(path, '.git'))
    fixtureGit(repo, ['worktree', 'prune'])
    expect(await listed(path)).toBe(false)

    await expect(gitWorktreeRemove(boundGit(repo), path)).rejects.toThrow(/not a worktree/)
    expect(existsSync(path)).toBe(true)
    await gitWorktreeRemove(boundGit(repo), path, { worktreeRoot: join(root, 'worktrees') })
    expect(existsSync(path)).toBe(false)
    expect(existsSync(join(root, 'outside', 'keep.txt'))).toBe(true)
  })

  it('never removes a folder that holds a checkout git lists: the project, with its .git, or a worktree', async () => {
    const path = join(root, 'worktrees', 'p', 'session-held')
    await gitWorktreeAdd(boundGit(repo), path, 'centralu/held')
    writeFileSync(join(path, 'a.txt'), 'not committed\n')

    await expect(gitWorktreeRemove(boundGit(repo), root, { worktreeRoot: root })).rejects.toThrow(/holds/)
    await expect(gitWorktreeRemove(boundGit(repo), join(root, 'worktrees', 'p'), { worktreeRoot: join(root, 'worktrees') })).rejects.toThrow(/holds/)
    expect(existsSync(join(repo, '.git'))).toBe(true)
    expect(existsSync(join(repo, 'a.txt'))).toBe(true)
    expect(existsSync(join(path, 'a.txt'))).toBe(true)
  })

  it('never removes a link, nor the worktree it leads to', async () => {
    const target = join(root, 'worktrees', 'p', 'session-target')
    await gitWorktreeAdd(boundGit(repo), target, 'centralu/target')
    writeFileSync(join(target, 'a.txt'), 'not committed\n')
    for (const type of ['junction', 'dir'] as const) {
      const link = join(root, 'worktrees', 'p', `session-${type}`)
      try {
        symlinkSync(target, link, type)
      } catch {
        continue
      }
      await expect(gitWorktreeRemove(boundGit(repo), link, { worktreeRoot: join(root, 'worktrees') })).rejects.toThrow(/is a link/)
      expect(existsSync(join(target, 'a.txt'))).toBe(true)
      expect(await listed(target)).toBe(true)
    }
  })

  it('removes nothing when only a leftover may go and git still lists the folder, as an unreadable list would look', async () => {
    const path = join(root, 'worktrees', 'p', 'session-listed')
    await gitWorktreeAdd(boundGit(repo), path, 'centralu/listed')
    writeFileSync(join(path, 'a.txt'), 'not committed\n')

    await expect(gitWorktreeRemove(boundGit(repo), path, { worktreeRoot: join(root, 'worktrees'), leftoverOnly: true })).rejects.toThrow(/still lists/)
    expect(existsSync(join(path, 'a.txt'))).toBe(true)
    expect(await listed(path)).toBe(true)
  })

  it('never takes another project\'s folder of worktrees for a leftover', async () => {
    const worktrees = join(root, 'worktrees')
    const otherProject = join(root, 'other-repo')
    fixtureGit(root, ['init', '-q', '-b', 'main', otherProject])
    writeFileSync(join(otherProject, 'a.txt'), 'x\n')
    fixtureGit(otherProject, ['add', '.'])
    fixtureGit(otherProject, ['commit', '-qm', 'init'])
    const theirs = join(worktrees, 'q', 'session-theirs')
    await gitWorktreeAdd(boundGit(otherProject), theirs, 'centralu/theirs')
    writeFileSync(join(theirs, 'a.txt'), 'not committed\n')

    await expect(gitWorktreeRemove(boundGit(repo), join(worktrees, 'q'), { worktreeRoot: worktrees })).rejects.toThrow(/not a worktree/)
    expect(existsSync(join(theirs, 'a.txt'))).toBe(true)
  })

  it.skipIf(process.platform !== 'win32')('removes a worktree named by its short name, git\'s entry included', async (ctx) => {
    const path = join(root, 'worktrees', 'a-folder-with-a-long-name', 'session-short')
    await gitWorktreeAdd(boundGit(repo), path, 'centralu/short')
    const short = spawnSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${path}") do @echo %~sI"`], { encoding: 'utf8', windowsVerbatimArguments: true }).stdout.trim()
    if (short.toLowerCase() === path.toLowerCase()) ctx.skip()

    await gitWorktreeRemove(boundGit(repo), short)
    expect(existsSync(path)).toBe(false)
    expect(await listed(path)).toBe(false)
  })

  it('keeps a folder git does not list that has a .git of its own', async () => {
    const other = join(root, 'other')
    fixtureGit(root, ['init', '-q', other])
    writeFileSync(join(other, 'work.txt'), 'someone else\'s')

    await expect(gitWorktreeRemove(boundGit(repo), other, { worktreeRoot: root })).rejects.toThrow(/not a worktree/)
    expect(existsSync(join(other, 'work.txt'))).toBe(true)
  })

  it('keeps a folder git does not list inside a checkout it lists, or of a folder that is no repository', async () => {
    const inside = join(repo, 'build')
    mkdirSync(inside)
    writeFileSync(join(inside, 'out.txt'), 'the project\'s')
    const plain = join(root, 'plain')
    mkdirSync(plain)
    writeFileSync(join(plain, 'data.txt'), 'kept')

    await expect(gitWorktreeRemove(boundGit(repo), inside, { worktreeRoot: root })).rejects.toThrow(/not a worktree/)
    await expect(gitWorktreeRemove(boundGit(plain), join(plain, 'data.txt'), { worktreeRoot: root })).rejects.toThrow(/not a worktree/)
    expect(existsSync(join(inside, 'out.txt'))).toBe(true)
    expect(existsSync(join(plain, 'data.txt'))).toBe(true)
  })

  it('keeps a locked worktree unless asked to take it anyway', async () => {
    const path = join(root, 'worktrees', 'p', 'session-locked')
    await gitWorktreeAdd(boundGit(repo), path, 'centralu/locked')
    fixtureGit(repo, ['worktree', 'lock', path])

    await expect(gitWorktreeRemove(boundGit(repo), path)).rejects.toThrow(/locked/)
    expect(existsSync(join(path, 'a.txt'))).toBe(true)
    await gitWorktreeRemove(boundGit(repo), path, { unlocked: true })
    expect(existsSync(path)).toBe(false)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says what was left when the folder cannot all be removed, and keeps git\'s entry so it can be tried again', async () => {
    const path = join(root, 'worktrees', 'p', 'session-stuck')
    await gitWorktreeAdd(boundGit(repo), path, 'centralu/stuck')
    mkdirSync(join(path, 'held'))
    writeFileSync(join(path, 'held', 'f.txt'), 'x')
    chmodSync(join(path, 'held'), 0o500)
    try {
      await expect(gitWorktreeRemove(boundGit(repo), path)).rejects.toThrow(/left/)
      expect(existsSync(join(path, 'held', 'f.txt'))).toBe(true)
      expect(await listed(path)).toBe(true)
    } finally {
      chmodSync(join(path, 'held'), 0o700)
    }
    await gitWorktreeRemove(boundGit(repo), path)
    expect(existsSync(path)).toBe(false)
  })
})

describe('the base a new worktree forks from (#1484)', () => {
  const sha = (cwd: string, ref: string) => fixtureGit(cwd, ['rev-parse', ref]).trim()
  const commit = (cwd: string, file: string) => {
    writeFileSync(join(cwd, file), `${file}\n`)
    fixtureGit(cwd, ['add', '.'])
    fixtureGit(cwd, ['commit', '-qm', file])
  }
  function withRemote(): { remoteTip: string } {
    const bare = join(root, 'origin.git')
    fixtureGit(root, ['init', '-q', '--bare', '-b', 'main', bare])
    fixtureGit(repo, ['remote', 'add', 'origin', bare])
    fixtureGit(repo, ['push', '-q', '-u', 'origin', 'main'])
    const other = join(root, 'other')
    fixtureGit(root, ['clone', '-q', bare, other])
    commit(other, 'ahead.txt')
    fixtureGit(other, ['push', '-q', 'origin', 'main'])
    return { remoteTip: sha(other, 'HEAD') }
  }

  it('forks from the fetched tip of the remote trunk when the checkout sits on an unrelated branch', async () => {
    const { remoteTip } = withRemote()
    fixtureGit(repo, ['switch', '-q', '--orphan', 'unrelated'])
    commit(repo, 'unrelated.txt')
    const base = await resolveForkBase(boundGit(repo), 'main')
    expect(base.sha).toBe(remoteTip)
    expect(base.ref).toBe('origin/main')
    expect(base.fact).toEqual({ how: 'fetched', there: 'origin/main', sha: remoteTip })
    const path = join(root, 'wt')
    await gitWorktreeAdd(boundGit(repo), path, 'centralu/x', base.sha ?? undefined)
    expect(sha(path, 'HEAD')).toBe(remoteTip)
    expect(fixtureGit(path, ['merge-base', 'HEAD', 'origin/main']).trim()).toBe(remoteTip)
    expect(() => fixtureGit(path, ['rev-parse', '--abbrev-ref', 'centralu/x@{upstream}'])).toThrow()
  })

  it('says which local commits of the trunk the worktree lacks', async () => {
    withRemote()
    commit(repo, 'local-only.txt')
    const base = await resolveForkBase(boundGit(repo), 'main')
    expect(base.fact).toMatchObject({ how: 'fetched', onlyLocal: { branch: 'main', n: 1 } })
  })

  it('a trunk held as "origin/main" and no trunk at all (the remote default) both fork from the remote tip', async () => {
    const { remoteTip } = withRemote()
    fixtureGit(repo, ['remote', 'set-head', 'origin', 'main'])
    expect((await resolveForkBase(boundGit(repo), 'origin/main')).sha).toBe(remoteTip)
    expect((await resolveForkBase(boundGit(repo), null)).sha).toBe(remoteTip)
  })

  it('a checkout on a detached HEAD does not matter', async () => {
    const { remoteTip } = withRemote()
    fixtureGit(repo, ['checkout', '-q', '--detach'])
    expect((await resolveForkBase(boundGit(repo), 'main')).sha).toBe(remoteTip)
  })

  it('without a remote it forks from the local trunk, not HEAD, and says there is no remote', async () => {
    const mainTip = sha(repo, 'main')
    fixtureGit(repo, ['switch', '-q', '-c', 'feature'])
    commit(repo, 'feature.txt')
    const base = await resolveForkBase(boundGit(repo), 'main')
    expect(base).toMatchObject({ sha: mainTip, ref: 'main' })
    expect(base.fact).toEqual({ how: 'fromLocal', why: null, ref: 'main', sha: mainTip })
    expect((await resolveForkBase(boundGit(repo), null)).sha).toBe(mainTip)
  })

  it('a fetch that fails forks from the newer of the local trunk and the last fetched tip, with how far behind', async () => {
    withRemote()
    fixtureGit(repo, ['fetch', '-q', 'origin'])
    const fetched = sha(repo, 'origin/main')
    fixtureGit(repo, ['remote', 'set-url', 'origin', join(root, 'gone.git')])
    const base = await resolveForkBase(boundGit(repo), 'main')
    expect(base).toMatchObject({ sha: fetched, ref: 'origin/main' })
    expect(base.fact).toMatchObject({ why: expect.stringContaining('Could not fetch origin') })
    fixtureGit(repo, ['update-ref', '-d', 'refs/remotes/origin/main'])
    fixtureGit(repo, ['switch', '-q', '-c', 'feature'])
    expect((await resolveForkBase(boundGit(repo), 'main')).ref).toBe('main')
  })

  it('a remote that failed is not fetched again for a while, also once it answers again (#1488)', async () => {
    const { remoteTip } = withRemote()
    const bare = join(root, 'origin.git')
    fixtureGit(repo, ['remote', 'set-url', 'origin', join(root, 'gone.git')])
    const first = await resolveForkBase(boundGit(repo), 'main')
    expect(first.fact).toMatchObject({ why: expect.stringContaining('Could not fetch origin') })
    expect(first.unfetched).toBe(true)
    fixtureGit(repo, ['remote', 'set-url', 'origin', bare])
    const second = await resolveForkBase(boundGit(repo), 'main')
    expect(second).toEqual(first)
    expect(second.sha).not.toBe(remoteTip)
    const other = join(root, 'second')
    fixtureGit(root, ['clone', '-q', bare, other])
    expect((await resolveForkBase(boundGit(other), 'main')).sha).toBe(remoteTip)
  })

  it('starts at once share one fetch, and a reachable remote is not taken for down by their race (#1488)', async () => {
    const { remoteTip } = withRemote()
    const answers = await Promise.all([1, 2, 3, 4, 5, 6].map(() => gitFetchBranch(boundGit(repo), 'origin', 'main')))
    expect(answers).toEqual(answers.map(() => ({ sha: remoteTip })))
    expect(await gitFetchBranch(boundGit(repo), 'origin', 'main')).toEqual({ sha: remoteTip })
  })

  it('a branch the remote does not have is not a failed remote: the next fetch is still made (#1488)', async () => {
    const { remoteTip } = withRemote()
    const bare = join(root, 'origin.git')
    expect(await gitFetchBranch(boundGit(repo), 'origin', 'no-such-branch')).toHaveProperty('why')
    expect(await gitFetchBranch(boundGit(repo), 'origin', 'main')).toEqual({ sha: remoteTip })
    fixtureGit(repo, ['remote', 'set-url', 'origin', join(root, 'gone.git')])
    const down = await gitFetchBranch(boundGit(repo), 'origin', 'main')
    expect(down).toHaveProperty('why')
    fixtureGit(repo, ['remote', 'set-url', 'origin', bare])
    expect(await gitFetchBranch(boundGit(repo), 'origin', 'main')).toEqual(down)
  })

  it('a fetch that hangs is ended at its bound and the worktree forks from what is here', async () => {
    fixtureGit(repo, ['remote', 'add', 'origin', 'ssh://example.invalid/x.git'])
    fixtureGit(repo, ['config', 'core.sshCommand', 'node -e "setTimeout(function(){},60000)"'])
    const started = Date.now()
    const base = await resolveForkBase(boundGit(repo), 'main', { timeoutMs: 1500 })
    expect(Date.now() - started).toBeLessThan(15_000)
    expect(base.sha).toBe(sha(repo, 'main'))
    expect(base.fact).toMatchObject({ why: expect.stringContaining('did not answer within 1500 ms') })
  })

  it('with no trunk anywhere it forks from HEAD and says so', async () => {
    fixtureGit(repo, ['branch', '-m', 'elsewhere'])
    const base = await resolveForkBase(boundGit(repo), null)
    expect(base).toMatchObject({ sha: sha(repo, 'HEAD'), ref: 'HEAD' })
    expect(base.fact).toEqual({ how: 'noTrunk', sha: sha(repo, 'HEAD') })
  })

  it('a repository with no commit yet has no base to record, and git still makes the worktree', async () => {
    const empty = join(root, 'empty')
    fixtureGit(root, ['init', '-q', '-b', 'main', empty])
    const base = await resolveForkBase(boundGit(empty), 'main')
    expect(base).toEqual({ sha: null, ref: 'HEAD', fact: { how: 'noCommit' } })
    const wt = await gitWorktreeAdd(boundGit(empty), join(root, 'wt-empty'), 'centralu/e', base.sha ?? undefined)
    expect(wt.branch).toBe('centralu/e')
  })

  const away = () => fixtureGit(repo, ['remote', 'set-url', 'origin', join(root, 'gone.git')])

  it.each([[true], [false]])('a trunk only the remote has is the base, the remote within reach: %s', async (within) => {
    const { remoteTip } = withRemote()
    fixtureGit(repo, ['fetch', '-q', 'origin'])
    fixtureGit(repo, ['switch', '-q', '--orphan', 'unrelated'])
    commit(repo, 'unrelated.txt')
    fixtureGit(repo, ['branch', '-D', 'main'])
    if (!within) away()
    for (const trunk of ['main', 'origin/main']) expect(await resolveForkBase(boundGit(repo), trunk)).toMatchObject({ sha: remoteTip, ref: 'origin/main' })
  })

  it('a trunk only this computer has is the base, the remote within reach or not', async () => {
    withRemote()
    fixtureGit(repo, ['switch', '-q', '-c', 'own-trunk'])
    commit(repo, 'own.txt')
    const own = { sha: sha(repo, 'own-trunk'), ref: 'own-trunk' }
    fixtureGit(repo, ['switch', '-q', 'main'])
    expect(await resolveForkBase(boundGit(repo), 'own-trunk')).toMatchObject(own)
    away()
    expect(await resolveForkBase(boundGit(repo), 'own-trunk')).toMatchObject(own)
  })

  it('a detached HEAD with no trunk anywhere is the base itself', async () => {
    fixtureGit(repo, ['checkout', '-q', '--detach'])
    fixtureGit(repo, ['branch', '-D', 'main'])
    expect(await resolveForkBase(boundGit(repo), null)).toMatchObject({ sha: sha(repo, 'HEAD'), fact: { how: 'noTrunk' } })
    expect(await resolveForkBase(boundGit(repo), 'main')).toMatchObject({ sha: sha(repo, 'HEAD'), fact: { how: 'fromHead' } })
  })

  it.each([
    ['shallow', ['--depth', '1']],
    ['partial', ['--filter=blob:none', '--no-checkout']],
  ])('a %s clone forks from the remote trunk, its remote within reach or not', async (_kind, how) => {
    const { remoteTip } = withRemote()
    const bare = join(root, 'origin.git')
    fixtureGit(bare, ['config', 'uploadpack.allowFilter', 'true'])
    const clone = join(root, 'clone')
    fixtureGit(root, ['clone', '-q', ...how, `file://${bare.replaceAll('\\', '/')}`, clone])
    const expected = { sha: remoteTip, ref: 'origin/main' }
    for (const trunk of ['main', null]) expect(await resolveForkBase(boundGit(clone), trunk)).toMatchObject(expected)
    fixtureGit(clone, ['remote', 'set-url', 'origin', join(root, 'gone.git')])
    for (const trunk of ['main', null]) expect(await resolveForkBase(boundGit(clone), trunk)).toMatchObject(expected)
    expect(await resolveForkBase(boundGit(clone), 'no-such-trunk')).toMatchObject({ sha: remoteTip, fact: { how: 'fromHead' } })
  })

  describe('when git does not answer a question about this repository (#3579)', () => {
    const noTrunk = () => void fixtureGit(repo, ['branch', '-m', 'elsewhere'])
    const withDefault = () => {
      withRemote()
      fixtureGit(repo, ['fetch', '-q', 'origin'])
      fixtureGit(repo, ['remote', 'set-head', 'origin', 'main'])
    }
    const outOfReach = () => {
      withDefault()
      away()
    }

    it.each<[string, RegExp, string | null, () => void]>([
      ['which remotes there are', /^remote$/, 'main', withDefault],
      ['what the default branch of the remote is', /^symbolic-ref /, null, withDefault],
      ['whether main is a branch here', /refs\/heads\/main/, null, () => {}],
      ['which remote the trunk belongs to', /^config --get branch\./, 'main', withDefault],
      ['where the local trunk is', /refs\/heads\/main/, null, outOfReach],
      ['where the fetched trunk is', /refs\/remotes\/origin\/main\^/, null, outOfReach],
      ['which of the two is newer', /^merge-base /, null, outOfReach],
      ['what HEAD is, with no trunk', /HEAD\^/, null, noTrunk],
      ['what HEAD is, with the trunk gone', /HEAD\^/, 'main', noTrunk],
    ])('%s: no other base is taken, and the reason is said', async (_what, question, trunk, setUp) => {
      setUp()
      const answered = await resolveForkBase(boundGit(repo), trunk)
      const git = gitSilentOn(question)
      await expect(resolveForkBase(boundGit(repo), trunk)).rejects.toThrow(SILENT)
      expect(git.asked).toHaveLength(1)
      git.answersAgain()
      expect(await resolveForkBase(boundGit(repo), trunk)).toEqual(answered)
    })

    it('where the trunk is after a fetch that worked: it is no failed fetch, and the next start fetches again', async () => {
      const { remoteTip } = withRemote()
      const git = gitSilentOn(/refs\/remotes\/origin\/main\^/)
      await expect(resolveForkBase(boundGit(repo), 'main')).rejects.toThrow(SILENT)
      git.answersAgain()
      expect(await resolveForkBase(boundGit(repo), 'main')).toMatchObject({ sha: remoteTip, fact: { how: 'fetched' } })
    })

    it.each<[string, () => unknown]>([
      ['git does not answer about it', () => gitSilentOn(/^rev-parse .*refs\/heads\/main/)],
      ['its file is empty after a crash, with nothing new to fetch', () => {
        fixtureGit(repo, ['fetch', '-q', 'origin'])
        writeFileSync(join(repo, '.git', 'refs', 'heads', 'main'), '')
      }],
    ])('a start on the fetched trunk does not need the local one: %s', async (_what, hurt) => {
      const { remoteTip } = withRemote()
      fixtureGit(repo, ['switch', '-q', '-c', 'feature'])
      hurt()
      expect(await resolveForkBase(boundGit(repo), 'main')).toEqual({ sha: remoteTip, ref: 'origin/main', fact: { how: 'fetched', there: 'origin/main', sha: remoteTip } })
    })

    it('whether the repository has an ssh command of its own: the fetch is made all the same', async () => {
      const { remoteTip } = withRemote()
      gitSilentOn(/core\.sshCommand/)
      expect(await resolveForkBase(boundGit(repo), 'main')).toMatchObject({ sha: remoteTip, fact: { how: 'fetched' } })
    })
  })
})

describe('a default branch with an odd name', () => {
  it('is a branch like any other when commits are compared with it', async () => {
    fixtureGit(repo, ['update-ref', 'refs/heads/-n0', 'main'])
    fixtureGit(repo, ['commit', '-q', '--allow-empty', '-m', 'work'])
    const [base = '', work = ''] = ['main~1', 'main'].map((name) => fixtureGit(repo, ['rev-parse', name]).trim())
    expect(await gitUnpublishedCommits(boundGit(repo), work, 'main', '-n0')).toBe(1)
    expect(await gitUnpublishedCommits(boundGit(repo), work, 'main', 'gone')).toBeNull()
    fixtureGit(repo, ['branch', 'merged', base])
    expect(await gitBranchMerged(boundGit(repo), 'merged', work, '-n0')).toBe(true)
  })
})

describe('commits a force-push replaced', () => {
  it('are read as commits alone where git is set to show signatures', async () => {
    const planted = plantedRepo()
    try {
      fixtureGit(planted.dir, ['update-ref', '--create-reflog', 'refs/remotes/origin/signed', planted.signed])
      expect(await gitRemoteTips(boundGit(planted.dir), 'origin', 'signed')).toEqual([planted.signed])
      await gitWorkOutOfStatus(boundGit(planted.dir), planted.signed)
      expect(planted.ran()).not.toContain('gpg')
    } finally {
      await removeTree(planted.root)
    }
  })

  it('count as pushed through the remote branch\'s reflog, so a rebased pull request does not read as unpublished work', async () => {
    const bare = join(root, 'origin.git')
    fixtureGit(root, ['init', '-q', '--bare', '-b', 'main', bare])
    fixtureGit(repo, ['remote', 'add', 'origin', bare])
    fixtureGit(repo, ['push', '-q', 'origin', 'main'])
    fixtureGit(repo, ['switch', '-q', '-c', 'feat'])
    fixtureGit(repo, ['commit', '-q', '--allow-empty', '-m', 'work'])
    const was = fixtureGit(repo, ['rev-parse', 'HEAD']).trim()
    fixtureGit(repo, ['push', '-q', 'origin', 'feat'])
    fixtureGit(repo, ['commit', '-q', '--amend', '--allow-empty', '-m', 'work, reworded'])
    fixtureGit(repo, ['push', '-q', '--force', 'origin', 'feat'])

    const tips = await gitRemoteTips(boundGit(repo), 'origin', 'feat')
    expect(tips).toContain(was)
    expect(await gitUnpublishedCommits(boundGit(repo), was, 'feat', 'main')).toBe(1)
    expect(await gitUnpublishedCommits(boundGit(repo), was, 'feat', 'main', tips)).toBe(0)
  })
})
