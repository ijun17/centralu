import { describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionInfo } from '@cc/protocol'
import { itSymlink, linkDir } from '../../link.test-helpers.js'
import { adapter, create, events, project, repo, root, store, useWorktreeRepo, useWorktreeWorld, wtMgr, wtRpc } from './manager-worktree.test-helpers.js'

useWorktreeWorld()

describe('worktree sessions: provisioning and merges', () => {
  useWorktreeRepo()

  it('provisioning (#69): files get copied, and setup runs inside the worktree with deterministic variables', async () => {
    writeFileSync(join(repo, '.env.local'), 'SECRET=1\n')
    store.projects.setWorktreeSetup(project.id, {
      command:
        process.platform === 'win32'
          ? 'echo %CENTRALU_WORKTREE%:%CENTRALU_WORKTREE_INDEX%> setup-ran.txt'
          : 'echo "$CENTRALU_WORKTREE:$CENTRALU_WORKTREE_INDEX" > setup-ran.txt',
      copyFiles: ['.env.local'],
    })

    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/provisioned',
    })) as SessionInfo

    expect(readFileSync(join(s.worktree!.path, '.env.local'), 'utf8')).toBe('SECRET=1\n')
    expect(readFileSync(join(s.worktree!.path, 'setup-ran.txt'), 'utf8').trim()).toBe('feat/provisioned:1')
  })

  it('a provisioning failure does not block session creation — a half-set workbench beats nothing at all', async () => {
    store.projects.setWorktreeSetup(project.id, { command: 'exit 7', copyFiles: ['does-not-exist.env'] })

    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true,
    })) as SessionInfo

    expect(s.worktree).not.toBeNull()
    expect(existsSync(s.worktree!.path)).toBe(true)
  })

  it('a setup command with no time left is not run, and the session is told', async () => {
    store.projects.setWorktreeSetup(project.id, { command: 'echo ran> setup-ran.txt', copyFiles: [] })
    const now = Date.now.bind(Date)
    let spent = 0
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + spent)
    const read = store.projects.worktreeSetup.bind(store.projects)
    const setup = vi.spyOn(store.projects, 'worktreeSetup').mockImplementation((id) => {
      spent = 3_600_000
      return read(id)
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    let s: SessionInfo
    try {
      s = await create(true)
    } finally {
      setup.mockRestore()
      clock.mockRestore()
      logged.mockRestore()
    }
    expect(existsSync(join(s.worktree!.path, 'setup-ran.txt'))).toBe(false)
    const notice = events.find((e) => e.type === 'notice' && e.sessionId === s.id && e.label === 'worktree setup')
    expect(notice && 'text' in notice ? notice.text : '').toContain("setup command not run, as the worktree's setup had no time left")
  })

  it('a path escaping the copy list is refused — only paths relative to the project are meant', async () => {
    const outside = join(root, 'outside-secret.txt')
    writeFileSync(outside, 'leak\n')
    store.projects.setWorktreeSetup(project.id, { command: '', copyFiles: ['../outside-secret.txt'] })

    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true,
    })) as SessionInfo

    expect(existsSync(join(s.worktree!.path, '..', 'outside-secret.txt'))).toBe(false)
    expect(existsSync(join(s.worktree!.path, 'outside-secret.txt'))).toBe(false)
  })

  itSymlink('a link pointing outside is not copied — judged by its resolved location, not its text (#95)', async () => {
    const secret = join(root, 'id_rsa')
    writeFileSync(secret, 'ssh-private-key\n')
    symlinkSync(secret, join(repo, '.env'))
    store.projects.setWorktreeSetup(project.id, { command: '', copyFiles: ['.env'] })

    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/planted',
    })) as SessionInfo

    expect(existsSync(join(s.worktree!.path, '.env'))).toBe(false)
    expect(() => lstatSync(join(s.worktree!.path, '.env'))).toThrow()
  })

  it('a link out to the outside hidden inside a directory does not survive in the worktree either (#95)', async () => {
    const outside = join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'id_rsa'), 'ssh-private-key\n')
    mkdirSync(join(repo, 'vendor', 'deep'), { recursive: true })
    writeFileSync(join(repo, 'vendor', 'deep', 'blob.bin'), 'payload\n')
    linkDir(outside, join(repo, 'vendor', 'leak'))
    store.projects.setWorktreeSetup(project.id, { command: '', copyFiles: ['vendor'] })

    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/planted-deep',
    })) as SessionInfo

    expect(readFileSync(join(s.worktree!.path, 'vendor', 'deep', 'blob.bin'), 'utf8')).toBe('payload\n')
    expect(() => lstatSync(join(s.worktree!.path, 'vendor', 'leak'))).toThrow()
  })

  itSymlink('a link that pointed inside the project arrives as a file — not a window back to the original repository (#95)', async () => {
    mkdirSync(join(repo, 'secrets'))
    writeFileSync(join(repo, 'secrets', 'real.env'), 'SECRET=1\n')
    symlinkSync(join(repo, 'secrets', 'real.env'), join(repo, '.env'))
    store.projects.setWorktreeSetup(project.id, { command: '', copyFiles: ['.env'] })

    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/deref',
    })) as SessionInfo

    const copied = join(s.worktree!.path, '.env')
    expect(lstatSync(copied).isSymbolicLink()).toBe(false)
    expect(readFileSync(copied, 'utf8')).toBe('SECRET=1\n')
    writeFileSync(copied, 'SECRET=2\n')
    expect(readFileSync(join(repo, 'secrets', 'real.env'), 'utf8')).toBe('SECRET=1\n')
  })

  itSymlink('a pnpm symlink forest crosses over as links — stripping even links that point inward would break node_modules (#95)', async () => {
    const inner = join(repo, 'node_modules', '.pnpm', 'pkg@1.0.0', 'node_modules', 'pkg')
    mkdirSync(inner, { recursive: true })
    writeFileSync(join(inner, 'index.js'), 'module.exports = 1\n')
    symlinkSync(join('.pnpm', 'pkg@1.0.0', 'node_modules', 'pkg'), join(repo, 'node_modules', 'pkg'))
    store.projects.setWorktreeSetup(project.id, { command: '', copyFiles: ['node_modules'] })

    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/pnpm',
    })) as SessionInfo

    const farmed = join(s.worktree!.path, 'node_modules', 'pkg')
    expect(lstatSync(farmed).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(farmed, 'index.js'), 'utf8')).toBe('module.exports = 1\n')
    expect(realpathSync(farmed).startsWith(realpathSync(s.worktree!.path))).toBe(true)
  })

  itSymlink('does not step through a link on the worktree side and write outside — the destination is checked at every level too (#95)', async () => {
    const outside = join(root, 'elsewhere')
    mkdirSync(outside)
    symlinkSync(outside, join(repo, 'out'))
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'link'], { cwd: repo })
    rmSync(join(repo, 'out'))
    mkdirSync(join(repo, 'out'))
    writeFileSync(join(repo, 'out', 'app.env'), 'SECRET=1\n')
    store.projects.setWorktreeSetup(project.id, { command: '', copyFiles: ['out/app.env'] })

    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/dst-link',
    })) as SessionInfo

    expect(s.worktree).not.toBeNull()
    expect(existsSync(join(outside, 'app.env'))).toBe(false)
  })

  it('merge detection (#69): only a branch that landed in the trunk becomes merged, not a freshly created one', async () => {
    const fresh = await create(true)
    const worked = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/done',
    })) as SessionInfo

    writeFileSync(join(worked.worktree!.path, 'work.txt'), 'done\n')
    const g = (dir: string, args: string[]) =>
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir })
    g(worked.worktree!.path, ['add', '.'])
    g(worked.worktree!.path, ['commit', '-qm', 'work'])
    g(repo, ['merge', '-q', '--no-ff', 'feat/done'])

    await wtMgr.merges.refreshMergedWorktrees(project.id)

    const after = new Map(wtMgr.table.listSessions().map((x) => [x.id, x]))
    expect(after.get(worked.id)?.worktreeMerged).toBe(true)
    expect(after.get(fresh.id)?.worktreeMerged).toBe(false)
    expect(events.some((e) => e.type === 'worktree_merged' && e.sessionId === worked.id)).toBe(true)
  })

  it('two questions about the same project at once find a merged branch once, and one asked meanwhile is asked again', async () => {
    const s = await create(true)
    const g = (dir: string, args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir })
    g(s.worktree!.path, ['commit', '-q', '--allow-empty', '-m', 'work'])
    g(repo, ['merge', '-q', '--no-ff', s.worktree!.branch])
    const looks = vi.spyOn(wtMgr.merges, 'refreshMergedWorktrees')
    for (let i = 0; i < 3; i++) wtMgr.merges.checkMergedInBackground(project.id)
    expect(looks).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(looks).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(wtMgr.merges.mergeChecks.size).toBe(0))
    expect(events.filter((e) => e.type === 'worktree_merged' && e.sessionId === s.id)).toHaveLength(1)
  })

  it('PR merge detection (#76): the PR state catches a squash merge local git cannot see', async () => {
    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/squashed',
    })) as SessionInfo

    const asked: string[] = []
    wtMgr.merges.prPollMs = 0
    wtMgr.merges.prLookup = async (_cwd, branch) => {
      asked.push(branch)
      return { number: 7, state: 'merged', url: 'https://github.com/x/y/pull/7' }
    }

    await wtMgr.merges.refreshMergedWorktrees(project.id)

    expect(asked).toContain('feat/squashed')
    const after = wtMgr.table.listSessions().find((x) => x.id === s.id)!
    expect(after.worktreeMerged).toBe(true)
    expect(after.worktreePr).toEqual({ number: 7, state: 'merged', url: 'https://github.com/x/y/pull/7' })
    expect(events.some((e) => e.type === 'worktree_pr' && e.sessionId === s.id)).toBe(true)
    expect(events.some((e) => e.type === 'worktree_merged' && e.sessionId === s.id)).toBe(true)
  })

  it('an open PR only lights up the chip — not merged. It becomes merged once the state changes (#76)', async () => {
    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/reviewing',
    })) as SessionInfo

    wtMgr.merges.prPollMs = 0
    let state: 'open' | 'merged' = 'open'
    wtMgr.merges.prLookup = async () => ({ number: 3, state, url: 'https://github.com/x/y/pull/3' })

    await wtMgr.merges.refreshMergedWorktrees(project.id)
    let after = wtMgr.table.listSessions().find((x) => x.id === s.id)!
    expect(after.worktreePr?.state).toBe('open')
    expect(after.worktreeMerged).toBe(false)

    state = 'merged'
    await wtMgr.merges.refreshMergedWorktrees(project.id)
    after = wtMgr.table.listSessions().find((x) => x.id === s.id)!
    expect(after.worktreeMerged).toBe(true)
    expect(events.filter((e) => e.type === 'worktree_pr' && e.sessionId === s.id).length).toBe(2)
  })

  it('asks the repository of the worktree, not the clone its project moved to: no merge that is not one (#3444)', async () => {
    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/same-name',
    })) as SessionInfo
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd })
    const clone = join(root, 'clone')
    git(root, 'clone', '-q', repo, clone)
    git(clone, 'commit', '-q', '--allow-empty', '-m', 'next')
    git(clone, 'branch', 'feat/same-name')
    await wtRpc('projects.setFolder', { projectId: project.id, path: clone })

    const askedIn: string[] = []
    wtMgr.merges.prPollMs = 0
    wtMgr.merges.prLookup = async (at) => (askedIn.push(realpathSync.native(at.cwd)), null)
    await wtMgr.merges.refreshMergedWorktrees(project.id)

    expect(wtMgr.table.sessionOf(s.id).worktreeMerged).toBe(false)
    expect(askedIn).toEqual([realpathSync.native(repo)])
  })

  it('starts no gh for a project whose folder is gone, so pull requests stay on for the others (#3373)', async () => {
    await create(true)
    renameSync(repo, `${repo}-away`)
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    wtMgr.merges.prLookup = null
    await wtMgr.merges.refreshMergedWorktrees(project.id)
    const lines = said.mock.calls.map(String)
    said.mockRestore()
    expect(lines.filter((l) => l.includes('gh not found'))).toEqual([])
  })

  it("credits a commit whose hash is not shown to the worktree's newest one, not the project's", async () => {
    const s = await create(true)
    const wt = s.worktree!.path
    adapter.last!.emitEvent({ type: 'tool_call', sessionId: s.id, callId: 'c1', input: {}, summary: { tool: 'Bash', title: 'git commit -qm mine', paths: [] } })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'mine'], { cwd: wt })
    const head = (cwd: string) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim()
    adapter.last!.emitEvent({ type: 'tool_result', sessionId: s.id, callId: 'c1', ok: true, summary: '' })
    await vi.waitFor(() => expect(store.sessions.commitSessions(project.id)).toEqual([{ sha: head(wt), sessionId: s.id }]))
    expect(head(wt)).not.toBe(head(repo))
  })

  it('a reorder during a merge sweep checks each session once (#1143: the sessions are sorted in place)', async () => {
    const a = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/sweep-a',
    })) as SessionInfo
    const b = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/sweep-b',
    })) as SessionInfo

    wtMgr.merges.prPollMs = 0
    const asked: string[] = []
    wtMgr.merges.prLookup = async (_cwd, branch) => {
      asked.push(branch)
      if (asked.length === 1) wtMgr.layout.reorderSessions(project.id, [b.id, a.id])
      return null
    }

    await wtMgr.merges.refreshMergedWorktrees(project.id)

    expect([...asked].sort()).toEqual(['feat/sweep-a', 'feat/sweep-b'])
  })

  it('quitting aborts a merge check still asking about a PR and waits for it, so no gh outlives the host (#368)', async () => {
    await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/quit-midway',
    })
    wtMgr.merges.prPollMs = 0
    let signal: AbortSignal | undefined
    let finish!: () => void
    const finished = new Promise<void>((r) => (finish = r))
    wtMgr.merges.prLookup = async (_cwd, _branch, s) => {
      signal = s
      await finished
      return null
    }

    wtMgr.merges.checkMergedInBackground(project.id)
    await vi.waitFor(() => expect(signal).toBeDefined())

    let disposed = false
    const disposing = wtMgr.tenure.disposeAll().then(() => void (disposed = true))
    await vi.waitFor(() => expect(signal!.aborted).toBe(true))
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
    expect(disposed).toBe(false)

    finish()
    await disposing
    expect(disposed).toBe(true)
  })

  it('asks only once if gh is missing, and does not ask again within the TTL (#76)', async () => {
    await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/no-gh',
    })

    let calls = 0
    wtMgr.merges.prLookup = async () => {
      calls++
      return null
    }
    await wtMgr.merges.refreshMergedWorktrees(project.id)
    await wtMgr.merges.refreshMergedWorktrees(project.id)
    expect(calls).toBe(1)

    wtMgr.merges.prPollMs = 0
    let enoentCalls = 0
    wtMgr.merges.prLookup = async () => {
      enoentCalls++
      return 'unavailable'
    }
    await wtMgr.merges.refreshMergedWorktrees(project.id)
    await wtMgr.merges.refreshMergedWorktrees(project.id)
    expect(enoentCalls).toBe(1)
  })

  it('forgets when it last asked about a branch once the session is deleted or merged (#392)', async () => {
    const checked = () => [...(wtMgr as unknown as { merges: { prCheckedAt: Map<string, number> } }).merges.prCheckedAt.keys()]
    const gone = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/pr-gone',
    })) as SessionInfo
    const landed = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/pr-landed',
    })) as SessionInfo
    wtMgr.merges.prPollMs = 0
    wtMgr.merges.prLookup = async () => ({ number: 9, state: 'open', url: 'https://github.com/x/y/pull/9' })
    await wtMgr.merges.refreshMergedWorktrees(project.id)
    expect(checked()).toEqual(expect.arrayContaining([gone.id, landed.id]))

    await wtRpc('agents.deleteSession', { sessionId: gone.id })
    expect(checked()).not.toContain(gone.id)

    wtMgr.merges.prLookup = async () => ({ number: 9, state: 'merged', url: 'https://github.com/x/y/pull/9' })
    await wtMgr.merges.refreshMergedWorktrees(project.id)
    expect(wtMgr.table.listSessions().find((x) => x.id === landed.id)?.worktreeMerged).toBe(true)
    expect(checked()).not.toContain(landed.id)
  })
})
