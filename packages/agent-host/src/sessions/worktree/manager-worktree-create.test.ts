import { trustedProject } from '../trusted-project.test-helpers.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, closeSync, constants as fsConstants, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { wireHostMail } from '../host-mail.test-helpers.js'
import type { SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { testHost } from '../../test-host.js'
import { CwdFiledAdapter } from '../manager.test-helpers.js'
import { itSymlink } from '../../link.test-helpers.js'
import { sharedRepo } from '../../shared-repo.test-helpers.js'
import { gitSilentOn, SILENT } from '../../dev-services/silent-git.test-helpers.js'
import { createRpcHandler, adapter, create, events, project, repo, root, store, template, useWorktreeRepo, useWorktreeWorld, wtMgr, wtRoot, wtRpc } from './manager-worktree.test-helpers.js'

useWorktreeWorld()

describe('worktree sessions', () => {
  useWorktreeRepo()

  it('launches in the worktree when on, and in the project directory when off', async () => {
    const plain = await create(false)
    expect(plain.worktree).toBeNull()
    expect(adapter.lastCwd).toBe(repo)

    const isolated = await create(true)
    expect(isolated.worktree?.path.startsWith(wtRoot)).toBe(true)
    expect(isolated.worktree?.branch).toMatch(/^centralu\//)
    expect(adapter.lastCwd).toBe(isolated.worktree?.path)
    expect(existsSync(join(isolated.worktree!.path, 'a.txt'))).toBe(true)
  })

  it('creates nothing outside the worktree root when the project id is a path (#132)', async () => {
    const escaped = join(root, 'escaped')
    await expect(
      wtRpc('agents.createSession', { projectId: '../escaped', cwd: repo, tool: 'claude', worktree: true }),
    ).rejects.toThrow(/project id/i)
    expect(existsSync(escaped)).toBe(false)
    await expect(
      wtMgr.starts.createSession({ projectId: '../escaped', cwd: repo, tool: 'claude', worktree: true }),
    ).rejects.toThrow(/Not a project id/)
    expect(existsSync(escaped)).toBe(false)
    const branches = execFileSync('git', ['branch', '--list', 'centralu/*'], { cwd: repo, encoding: 'utf8' })
    expect(branches).toBe('')
  })

  it('returns to the same worktree even after turning the app off and on and resuming', async () => {
    const s = await create(true)
    const path = s.worktree!.path

    const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
    const restarted = testHost(store, adapters, () => {}, undefined, { worktreeRoot: wtRoot })
    restarted.merges.prLookup = async () => null
    const restartedRpc = createRpcHandler(restarted, adapters)
    adapter.lastCwd = null

    await restartedRpc('agents.resumeSession', { sessionId: s.id })

    expect(adapter.lastCwd).toBe(path)
    expect(adapter.lastCwd).not.toBe(repo)
  })

  it("the wake-up catch-up also reads from the worktree's history", async () => {
    const a = new CwdFiledAdapter()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
    const first = testHost(store, adapters, () => {}, undefined, { worktreeRoot: wtRoot })
    first.merges.prLookup = async () => null
    const s = (await createRpcHandler(first, adapters)('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true,
    })) as SessionInfo
    await first.tenure.disposeAll()

    a.toolHistory = [{ role: 'user', text: 'something said in the worktree terminal' }]
    const restarted = testHost(store, adapters, () => {}, undefined, { worktreeRoot: wtRoot })
    restarted.merges.prLookup = async () => null
    await restarted.processes.resumeSession(s.id)

    const texts = store.messages.loadMessages(s.id, 200).map((r) => (r.payload as { text?: string }).text)
    expect(texts).toContain('something said in the worktree terminal')
    expect(a.readFrom).toEqual([s.worktree!.path])
  })

  it('remembers the worktree even after the host restarts', async () => {
    const s = await create(true)
    const path = s.worktree!.path

    const restarted = testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), () => {}, undefined, { worktreeRoot: wtRoot })
    restarted.merges.prLookup = async () => null
    const found = restarted.table.listSessions().find((x) => x.id === s.id)

    expect(found?.worktree).toEqual({ path, branch: s.worktree!.branch, base: s.worktree!.base })
  })

  it('does not create one and states the reason when it is not a git repository', async () => {
    const plainDir = join(root, 'not-a-repo')
    mkdirSync(plainDir)
    const p2 = await trustedProject(wtRpc, plainDir)

    await expect(
      wtRpc('agents.createSession', { projectId: p2.id, cwd: plainDir, tool: 'claude', worktree: true }),
    ).rejects.toThrow(/git repository/i)

    expect(wtMgr.table.listSessions().some((x) => x.projectId === p2.id)).toBe(false)
  })

  it('leaves no worktree behind when the tool fails to start', async () => {
    adapter.failCreate = 'claude is not installed'
    await expect(create(true)).rejects.toThrow()

    const left = existsSync(join(wtRoot, project.id)) ? readdirSync(join(wtRoot, project.id)) : []
    expect(left).toEqual([])
  })

  it('leaves no branch behind when the tool fails to start — fixed, the same name can be reused (#167)', async () => {
    const branches = () =>
      execFileSync('git', ['branch', '--format=%(refname:short)'], { cwd: repo }).toString().split('\n').filter(Boolean)
    adapter.failCreate = 'claude is not installed'
    const named = { projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat-login' }
    await expect(wtRpc('agents.createSession', named)).rejects.toThrow(/not installed/)
    await expect(create(true)).rejects.toThrow(/not installed/)
    expect(branches()).toEqual(['main'])

    adapter.failCreate = null
    const s = (await wtRpc('agents.createSession', named)) as SessionInfo
    expect(s.worktree?.branch).toBe('feat-login')
  })

  it('leaves no worktree or branch behind when its setup throws after the checkout (#774)', async () => {
    const branches = () =>
      execFileSync('git', ['branch', '--format=%(refname:short)'], { cwd: repo }).toString().split('\n').filter(Boolean)
    const setup = vi.spyOn(store.projects, 'worktreeSetup').mockImplementation(() => {
      throw new Error('the settings could not be read')
    })
    try {
      await expect(
        wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat-setup' }),
      ).rejects.toMatchObject({
        message: expect.stringMatching(/Could not set up the worktree: the settings could not be read/),
        data: { step: 'worktree_setup', cause: 'the settings could not be read', left: [] },
      })
    } finally {
      setup.mockRestore()
    }
    const left = existsSync(join(wtRoot, project.id)) ? readdirSync(join(wtRoot, project.id)) : []
    expect(left).toEqual([])
    expect(branches()).toEqual(['main'])
    expect(wtMgr.table.listSessions()).toEqual([])
  })

  it('leaves no worktree or branch behind when a step before the tool starts throws (#774)', async () => {
    const branches = () =>
      execFileSync('git', ['branch', '--format=%(refname:short)'], { cwd: repo }).toString().split('\n').filter(Boolean)
    const sink = vi.spyOn(wtMgr.processes, 'handleSink').mockImplementation(() => {
      throw new Error('no sink')
    })
    try {
      await expect(create(true)).rejects.toThrow(/no sink/)
    } finally {
      sink.mockRestore()
    }
    const left = existsSync(join(wtRoot, project.id)) ? readdirSync(join(wtRoot, project.id)) : []
    expect(left).toEqual([])
    expect(branches()).toEqual(['main'])
  })

  it('what the setup could not do is said at the top of the new session', async () => {
    store.projects.setWorktreeSetup(project.id, { command: '', copyFiles: ['.env'] })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    let s: SessionInfo
    try {
      s = await create(true)
    } finally {
      logged.mockRestore()
    }
    const notice = events.find((e) => e.type === 'notice' && e.sessionId === s.id && e.label === 'worktree setup')
    expect(notice && 'text' in notice ? notice.text : '').toContain('copy skipped (missing): .env')
    store.projects.setWorktreeSetup(project.id, { command: '', copyFiles: [] })
    const clean = await create(true)
    expect(events.some((e) => e.type === 'notice' && e.sessionId === clean.id && e.label === 'worktree setup')).toBe(false)
  })

  it('the answer names the base the worktree forked from, and the session says when the remote could not be fetched', async () => {
    const plain = (await wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat-base-a' })) as SessionInfo & { worktreeBase?: string }
    expect(plain.worktreeBase).toContain(plain.worktree!.base!.slice(0, 9))
    expect(events.some((e) => e.type === 'notice' && e.sessionId === plain.id && e.label === 'worktree setup')).toBe(false)
    execFileSync('git', ['remote', 'add', 'origin', join(wtRoot, 'gone.git')], { cwd: repo })
    const fell = (await wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat-base-b' })) as SessionInfo & { worktreeBase?: string }
    expect(fell.worktreeBase).toContain('Could not fetch origin')
    const notice = events.find((e) => e.type === 'notice' && e.sessionId === fell.id && e.label === 'worktree setup')
    expect(notice && 'text' in notice ? notice.text : '').toBe(fell.worktreeBase)
    execFileSync('git', ['branch', 'pr/here'], { cwd: repo })
    const taken = (await wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'pr/here' })) as SessionInfo & { worktreeBase?: string }
    expect(taken.worktreeBase).toContain('not compared with a remote')
    const takenNotice = events.find((e) => e.type === 'notice' && e.sessionId === taken.id && e.label === 'worktree setup')
    expect(takenNotice && 'text' in takenNotice ? takenNotice.text : '').toBe(taken.worktreeBase)
  })

  itSymlink('the session still comes up even if the tree being copied has an unreadable file — the copy failure is logged and said in the session (#167, #841)', async () => {
    const nm = join(repo, 'node_modules')
    mkdirSync(join(nm, 'pkg'), { recursive: true })
    writeFileSync(join(nm, 'pkg', 'index.js'), 'module.exports = 1\n')
    symlinkSync('pkg', join(nm, 'alias'))
    mkdirSync(join(nm, 'zzz'))
    writeFileSync(join(nm, 'zzz', 'secret'), 'x')
    const locked = process.platform === 'win32' ? openSync(join(nm, 'zzz', 'secret'), fsConstants.O_RDONLY | 0x10000000) : null
    if (locked === null) chmodSync(join(nm, 'zzz', 'secret'), 0o000)
    writeFileSync(join(repo, '.gitignore'), 'node_modules\n')
    store.projects.setWorktreeSetup(project.id, { command: '', copyFiles: ['node_modules'] })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const s = (await wtRpc('agents.createSession', {
        projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat-x',
      })) as SessionInfo
      expect(wtMgr.table.listSessions().some((x) => x.id === s.id)).toBe(true)
      expect(logged.mock.calls.some(([line]) => String(line).startsWith('[worktree] copy failed: node_modules'))).toBe(true)
      expect(events.some((e) => e.type === 'notice' && e.sessionId === s.id && e.text.includes('copy failed: node_modules'))).toBe(true)
    } finally {
      logged.mockRestore()
      if (locked !== null) closeSync(locked)
      else chmodSync(join(nm, 'zzz', 'secret'), 0o644)
    }
  })

  it('a worktree session the person makes stands on its own: no manager is made for it', async () => {
    const isolated = await create(true)
    expect(isolated.parentSessionId).toBeNull()
    expect(wtMgr.table.listSessions().map((x) => x.name)).not.toContain('Worktree manager')
    expect(wtMgr.tools.roleOf(isolated.id)).toBe('session')
    const parent = await create(false)
    const child = await wtMgr.starts.createSession({ projectId: project.id, cwd: repo, tool: 'claude', worktree: true, askedBy: parent.id })
    expect(child.parentSessionId).toBe(parent.id)
    expect(wtMgr.tools.roleOf(parent.id)).toBe('session')
  })

  it('choosing a branch name makes it both the branch name and the session name (#69)', async () => {
    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/login-fix',
    })) as SessionInfo

    expect(s.worktree?.branch).toBe('feat/login-fix')
    expect(s.name).toBe('feat/login-fix')
    expect(s.autoNamed).toBe(false)
    const head = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: s.worktree!.path, encoding: 'utf8',
    }).trim()
    expect(head).toBe('feat/login-fix')
  })

  it('can choose where to branch off (user feedback 2026-09-07) — from that branch, not the trunk or HEAD', async () => {
    execFileSync('git', ['checkout', '-q', '-b', 'release'], { cwd: repo })
    writeFileSync(join(repo, 'only-on-release.txt'), 'x\n')
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'release'], { cwd: repo })
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: repo })

    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBase: 'release',
    })) as SessionInfo

    expect(existsSync(join(s.worktree!.path, 'only-on-release.txt'))).toBe(true)
  })

  describe('a branch that is already there (#1662)', () => {
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'maintenance.auto=false', ...args], { cwd, encoding: 'utf8' }).trim()
    const commit = (cwd: string, file: string) => {
      writeFileSync(join(cwd, file), `${file}\n`)
      git(cwd, 'add', '.')
      git(cwd, 'commit', '-qm', file)
      return git(cwd, 'rev-parse', 'HEAD')
    }
    const pushedOnce = sharedRepo((dir) => {
      git(dir, 'init', '-q', '--bare', '-b', 'main')
      git(template, 'push', '-q', dir, 'main')
    })
    beforeEach(() => {
      cpSync(pushedOnce(), join(root, 'origin.git'), { recursive: true })
      git(repo, 'remote', 'add', 'origin', join(root, 'origin.git'))
      git(repo, 'update-ref', 'refs/remotes/origin/main', 'main')
      writeFileSync(join(repo, '.git', 'info', 'exclude'), 'node_modules\n')
    })
    const cloneOfOrigin = () => {
      git(root, 'clone', '-q', join(root, 'origin.git'), 'other')
      return join(root, 'other')
    }
    const start = (branch: string) =>
      wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: branch }) as Promise<SessionInfo>
    const headOf = (s: SessionInfo) => git(s.worktree!.path, 'rev-parse', 'HEAD')
    const archived = async (branch: string) => {
      const s = await start(branch)
      commit(s.worktree!.path, `${branch.replace('/', '-')}.txt`)
      git(s.worktree!.path, 'push', '-q', 'origin', branch)
      await wtRpc('agents.deleteSession', { sessionId: s.id, worktree: 'keep' })
      expect(existsSync(s.worktree!.path)).toBe(true)
      return s
    }

    it('a branch only the remote has: the worktree starts on its head and tracks it', async () => {
      const other = cloneOfOrigin()
      git(other, 'checkout', '-q', '-b', 'pr/remote')
      const tip = commit(other, 'remote.txt')
      git(other, 'push', '-q', 'origin', 'pr/remote')

      const s = await start('pr/remote')
      expect(headOf(s)).toBe(tip)
      expect(git(s.worktree!.path, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/pr/remote')
    })

    it("takes over an archived session's clean worktree, long paths and junctions in it, and moves a local branch behind to the remote's head", async () => {
      const old = await archived('pr/behind')
      let deep = join(old.worktree!.path, 'node_modules', '.pnpm')
      for (let i = 0; i < 12; i++) deep = join(deep, `segment-${i}-abcdefghijklmnopqrst`)
      mkdirSync(deep, { recursive: true })
      writeFileSync(join(deep, 'index.js'), 'x')
      mkdirSync(join(root, 'outside'))
      writeFileSync(join(root, 'outside', 'keep.txt'), 'kept')
      symlinkSync(join(root, 'outside'), join(old.worktree!.path, 'node_modules', 'away'), 'junction')
      const other = cloneOfOrigin()
      git(other, 'checkout', '-q', 'pr/behind')
      const tip = commit(other, 'review-fix.txt')
      git(other, 'push', '-q', 'origin', 'pr/behind')

      const s = await start('pr/behind')
      expect(headOf(s)).toBe(tip)
      expect(existsSync(old.worktree!.path)).toBe(false)
      expect(readFileSync(join(root, 'outside', 'keep.txt'), 'utf8')).toBe('kept')
    })

    it('a remote rebased since: the commits it replaced were pushed, so the old worktree and branch give way to its head', async () => {
      const old = await archived('pr/rebased')
      const other = cloneOfOrigin()
      git(other, 'checkout', '-q', 'pr/rebased')
      git(other, 'commit', '-q', '--amend', '-m', 'rebased')
      git(other, 'push', '-q', '--force', 'origin', 'pr/rebased')
      const tip = git(other, 'rev-parse', 'HEAD')

      const s = await start('pr/rebased')
      expect(headOf(s)).toBe(tip)
      expect(existsSync(old.worktree!.path)).toBe(false)
    })

    it("leaves an archived session's worktree with an edit git was told not to show", async () => {
      const old = await archived('pr/hidden')
      git(old.worktree!.path, 'update-index', '--skip-worktree', 'pr-hidden.txt')
      writeFileSync(join(old.worktree!.path, 'pr-hidden.txt'), 'edited')
      await expect(start('pr/hidden')).rejects.toThrow('holds files git was told not to compare (pr-hidden.txt)')
      expect(readFileSync(join(old.worktree!.path, 'pr-hidden.txt'), 'utf8')).toBe('edited')
    })

    it("puts an archived session's worktree back that a removal cut off part way left aside, before it judges it", async () => {
      const old = await archived('pr/aside')
      const { path } = old.worktree!
      writeFileSync(join(path, 'staged.txt'), 'only here')
      git(path, 'add', 'staged.txt')
      mkdirSync(join(wtRoot, 'places'), { recursive: true })
      renameSync(path, join(wtRoot, 'places', `.aside-${old.id}`))
      await expect(start('pr/aside')).rejects.toThrow('holds 1 uncommitted file')
      expect(git(path, 'status', '--porcelain')).toBe('A  staged.txt')
    })

    it("takes over an archived session's worktree made under another root, by the path the session recorded", async () => {
      const old = await archived('pr/moved-root')
      await wtMgr.tenure.disposeAll()
      const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
      const next = testHost(store, adapters, (e) => events.push(e), undefined, { worktreeRoot: join(root, 'data', 'worktrees') })
      next.merges.prLookup = async () => null
      try {
        const s = (await createRpcHandler(next, adapters)('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'pr/moved-root' })) as SessionInfo
        expect(s.worktree!.path.startsWith(join(root, 'data', 'worktrees'))).toBe(true)
        expect(existsSync(old.worktree!.path)).toBe(false)
      } finally {
        await next.tenure.disposeAll()
      }
    })

    it("keeps an archived session's worktree that another session still works in", async () => {
      const s = await start('pr/occupied')
      commit(s.worktree!.path, 'occupied.txt')
      git(s.worktree!.path, 'push', '-q', 'origin', 'pr/occupied')
      const helper = await wtMgr.starts.createSession({ projectId: project.id, cwd: s.worktree!.path, tool: 'claude', askedBy: s.id })
      wtMgr.sessionSettings.rename(helper.id, 'helper')
      await wtRpc('agents.deleteSession', { sessionId: s.id, worktree: 'keep' })

      await expect(start('pr/occupied')).rejects.toThrow(/is in use by “helper”/)
      expect(existsSync(s.worktree!.path)).toBe(true)
    })

    describe('handed off in its worktree', () => {
      beforeEach(() => void wireHostMail(wtMgr, store))
      const handedOff = async (s: SessionInfo, deleteOld = false) =>
        ((await wtRpc('agents.handoff', { sessionId: s.id, tool: 'claude', deleteOld })) as { heir: SessionInfo }).heir

      it('the new session works in it, on its branch and from its base', async () => {
        const s = await start('pr/handed')
        commit(s.worktree!.path, 'handed.txt')
        const heir = await handedOff(s)
        expect(heir).toMatchObject({ folder: s.worktree!.path, worktree: { path: s.worktree!.path, branch: 'pr/handed', base: s.worktree!.base } })
        git(repo, 'merge', '-q', '--no-ff', 'pr/handed')
        await wtMgr.merges.refreshMergedWorktrees(project.id)
        expect(wtMgr.table.listSessions().find((x) => x.id === heir.id)?.worktreeMerged).toBe(true)
      })

      it('a session that works in the worktree of its parent is handed off there too, not in the main checkout', async () => {
        const s = await start('pr/parent')
        const helper = await wtMgr.starts.createSession({ projectId: project.id, cwd: s.worktree!.path, tool: 'claude', askedBy: s.id })
        expect(await handedOff(helper)).toMatchObject({ folder: s.worktree!.path, worktree: null, askedBy: s.id })
      })

      it('the worktree stays with the new session when the original is archived with it, over a restart, and goes with the new one', async () => {
        const s = await start('pr/kept')
        const { path } = s.worktree!
        const heir = await handedOff(s)
        expect(await wtRpc('agents.deleteSession', { sessionId: s.id, worktree: 'delete' })).toMatchObject({ folder: 'stayed' })
        const restarted = testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), () => {}, undefined, { worktreeRoot: wtRoot })
        wireHostMail(restarted, store)
        await restarted.worktree.removeUnstarted()
        await restarted.worktree.sweepLeftovers()
        expect(existsSync(join(path, 'a.txt'))).toBe(true)
        expect(restarted.table.listSessions().find((x) => x.id === heir.id)?.worktree).toEqual(s.worktree)
        await restarted.tenure.disposeAll()
        expect(await wtRpc('agents.deleteSession', { sessionId: heir.id, worktree: 'delete' })).toMatchObject({ folder: 'deleted' })
        expect(existsSync(path)).toBe(false)
      })

      it('a new start on its branch does not take it from the new session once the original is archived', async () => {
        const s = await start('pr/again')
        commit(s.worktree!.path, 'again.txt')
        git(s.worktree!.path, 'push', '-q', 'origin', 'pr/again')
        const heir = await handedOff(s, true)
        wtMgr.sessionSettings.rename(heir.id, 'heir')
        await expect(start('pr/again')).rejects.toThrow(/is in use by “heir”/)
        expect(existsSync(s.worktree!.path)).toBe(true)
      })

      it('starts in the new folder of the project, also while the old one is still there, for a session and its helper from before', async () => {
        const s = (await wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude' })) as SessionInfo
        const helper = await wtMgr.starts.createSession({ projectId: project.id, cwd: repo, tool: 'claude', askedBy: s.id })
        const inTree = await start('pr/stays')
        const clone = join(root, 'clone')
        git(root, 'clone', '-q', repo, clone)
        const { path } = (await wtRpc('projects.setFolder', { projectId: project.id, path: clone })) as { path: string }
        expect(path).not.toBe(repo)
        expect([(await handedOff(s)).folder, (await handedOff(helper)).folder, (await handedOff(inTree)).folder]).toEqual([path, path, inTree.worktree!.path])
        expect(existsSync(repo)).toBe(true)
      })

      it('starts in the new folder of a project that was itself a worktree of another one, where only the session of that worktree goes on', async () => {
        const s = await start('pr/project')
        const own = (await wtRpc('projects.add', { path: s.worktree!.path })) as { id: string; path: string }
        await wtRpc('projects.setTrusted', { projectId: own.id, trusted: true })
        const inIt = (await wtRpc('agents.createSession', { projectId: own.id, cwd: own.path, tool: 'claude' })) as SessionInfo
        const clone = join(root, 'clone')
        git(root, 'clone', '-q', repo, clone)
        const { path } = (await wtRpc('projects.setFolder', { projectId: own.id, path: clone })) as { path: string }
        expect([(await handedOff(inIt)).folder, (await handedOff(s)).folder]).toEqual([path, s.worktree!.path])
      })

      it('starts in the folder of the project when the worktree is gone', async () => {
        const s = await start('pr/gone')
        rmSync(s.worktree!.path, { recursive: true, force: true })
        expect(await handedOff(s)).toMatchObject({ folder: repo, worktree: null })
      })
    })

    it("keeps an archived session's worktree that the person added as a project (#3277)", async () => {
      const s = await archived('pr/mine')
      store.projects.addProject({ id: 'mine', path: s.worktree!.path, name: 'Mine', trusted: true })

      await expect(start('pr/mine')).rejects.toThrow(/is the project “Mine”/)
      expect(existsSync(s.worktree!.path)).toBe(true)
    })

    it("never takes a worktree named as an archived session that is not the one it recorded", async () => {
      const old = await archived('pr/recorded')
      const namesake = join(root, 'elsewhere', old.id)
      git(repo, 'worktree', 'add', '-q', '-b', 'pr/namesake', namesake)

      await expect(start('pr/namesake')).rejects.toThrow(/not the worktree of an archived session/)
      expect(existsSync(namesake)).toBe(true)
    })

    it("never takes another project's archived worktree, though both are of one repository", async () => {
      const old = await archived('pr/other-project')
      mkdirSync(join(repo, 'sub'))
      const sub = (await wtRpc('projects.add', { path: join(repo, 'sub') })) as { id: string }
      await wtRpc('projects.setTrusted', { projectId: sub.id, trusted: true })

      await expect(
        wtRpc('agents.createSession', { projectId: sub.id, cwd: join(repo, 'sub'), tool: 'claude', worktree: true, worktreeBranch: 'pr/other-project' }),
      ).rejects.toThrow(/not the worktree of an archived session/)
      expect(existsSync(old.worktree!.path)).toBe(true)
    })

    it("keeps an archived session's worktree with uncommitted changes, and says whose it is", async () => {
      const old = await archived('pr/dirty')
      writeFileSync(join(old.worktree!.path, 'a.txt'), 'not committed\n')

      await expect(start('pr/dirty')).rejects.toThrow(new RegExp(`archived session "${old.name}".*uncommitted`))
      expect(readFileSync(join(old.worktree!.path, 'a.txt'), 'utf8')).toBe('not committed\n')
    })

    it("keeps an archived session's worktree and branch with a commit no remote has", async () => {
      const old = await archived('pr/unpushed')
      const mine = commit(old.worktree!.path, 'only-here.txt')

      await expect(start('pr/unpushed')).rejects.toThrow(/1 commit\(s\) that origin\/pr\/unpushed does not/)
      expect(git(old.worktree!.path, 'rev-parse', 'HEAD')).toBe(mine)
      expect(git(repo, 'rev-parse', 'refs/heads/pr/unpushed')).toBe(mine)
    })

    it('a start that fails takes its new worktree away but keeps the branch that was there, commits and all', async () => {
      git(repo, 'branch', 'mine')
      git(repo, 'checkout', '-q', 'mine')
      const mine = commit(repo, 'only-local.txt')
      git(repo, 'checkout', '-q', 'main')
      adapter.failCreate = 'claude is not installed'

      await expect(start('mine')).rejects.toThrow(/not installed/)
      expect(git(repo, 'rev-parse', 'refs/heads/mine')).toBe(mine)
      expect(git(repo, 'worktree', 'list', '--porcelain')).not.toMatch(/branch refs\/heads\/mine/)
    })

    it("keeps an archived session's worktree with local commits when there is no remote to compare with", async () => {
      git(repo, 'remote', 'remove', 'origin')
      const old = await start('local/only')
      const mine = commit(old.worktree!.path, 'only-here.txt')
      await wtRpc('agents.deleteSession', { sessionId: old.id, worktree: 'keep' })

      await expect(start('local/only')).rejects.toThrow(new RegExp(`archived session "${old.name}".*1 commit that no remote and not the trunk has`))
      expect(git(old.worktree!.path, 'rev-parse', 'HEAD')).toBe(mine)
    })

    it("never takes a worktree a session not archived works in", async () => {
      const live = await start('pr/live')

      await expect(start('pr/live')).rejects.toThrow(new RegExp(`a folder named for the session "${live.name}", which is not archived`))
      expect(existsSync(join(live.worktree!.path, 'a.txt'))).toBe(true)
    })
  })

  it('refuses a request to branch off a branch that does not exist — quietly falling back to HEAD would surface the mistake only after a commit', async () => {
    await expect(
      wtRpc('agents.createSession', {
        projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBase: 'no-such-branch',
      }),
    ).rejects.toThrow(/Not a branch in this repository/)
    expect(wtMgr.table.listSessions().filter((x) => x.worktree).length).toBe(0)
  })

  it('a repository git refuses to read fails the worktree with that reason, said as a worktree failure (#841)', async () => {
    execFileSync('git', ['config', 'core.repositoryformatversion', '99'], { cwd: repo })
    try {
      await expect(wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree: true })).rejects.toThrow(
        /^Could not create the worktree: .*repo version/,
      )
      expect(wtMgr.table.listSessions().filter((x) => x.worktree).length).toBe(0)
    } finally {
      execFileSync('git', ['config', '--file', join(repo, '.git', 'config'), 'core.repositoryformatversion', '0'])
    }
  })

  it.each([
    ['the trunk', {}, /refs\/heads\/main/, `Could not create the worktree: ${SILENT}`],
    ['the remotes', {}, /^remote$/, `Could not create the worktree: ${SILENT}`],
    ['the branch that was named', { worktreeBranch: 'feat/asked' }, /refs\/heads\/feat\/asked/, `Could not create the worktree: ${SILENT}`],
    ['the branch to start from', { worktreeBase: 'main' }, /^rev-parse .*main/, SILENT],
  ])('a git that does not answer about %s fails the start with that reason, makes nothing, and the next start goes (#3579)', async (_what, more, question, reason) => {
    const start = () => wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree: true, ...more }) as Promise<SessionInfo>
    const branches = () => execFileSync('git', ['branch', '--format=%(refname:short)'], { cwd: repo, encoding: 'utf8' }).trim()
    const git = gitSilentOn(question)
    await expect(start()).rejects.toMatchObject({ message: reason })
    git.answersAgain()
    expect([branches(), wtMgr.table.listSessions(), existsSync(join(wtRoot, project.id))]).toEqual(['main', [], false])
    expect(existsSync(join((await start()).worktree!.path, 'a.txt'))).toBe(true)
  })

  it("the name is the branch even when unspecified — 'New session' is a blank, not a name", async () => {
    const s = await create(true)
    expect(s.name).toBe(s.worktree!.branch)
    expect(s.autoNamed).toBe(true)
  })

  it('refuses something that cannot be a branch name — git is the judge', async () => {
    await expect(
      wtRpc('agents.createSession', {
        projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'bad..name',
      }),
    ).rejects.toThrow(/Not a valid branch name/)
    expect(wtMgr.table.listSessions().filter((x) => x.worktree).length).toBe(0)
  })
})
