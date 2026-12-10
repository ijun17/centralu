/**
 * The host through RPC with an in-memory adapter: worktree sessions made, resumed, and the branch they are on (the world:
 * manager-worktree.test-helpers.ts). Provisioning and merges are in manager-worktree-provision.test.ts, deletion,
 * recovery and the manager era in manager-worktree-purge.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, closeSync, constants as fsConstants, existsSync, mkdirSync, openSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { testHost } from '../../test-host.js'
import { CwdFiledAdapter } from '../manager.test-helpers.js'
import { itSymlink } from '../../link.test-helpers.js'
import { createRpcHandler, adapter, create, events, project, repo, root, store, useWorktreeRepo, useWorktreeWorld, wtMgr, wtRoot, wtRpc } from './manager-worktree.test-helpers.js'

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
    // The one piece of evidence for isolation: the tool launched **in a different directory**.
    expect(adapter.lastCwd).toBe(isolated.worktree?.path)
    expect(existsSync(join(isolated.worktree!.path, 'a.txt'))).toBe(true)
  })

  /*
   * #132: the project id is a segment of the worktree path
   * (`<worktree root>/<project id>/<session id>`). If the id received over the wire is a path,
   * the worktree gets created outside the root — and it never even asked whether it was a
   * registered project. Reproduced end-to-end through a real RPC call.
   */
  it('creates nothing outside the worktree root when the project id is a path (#132)', async () => {
    const escaped = join(root, 'escaped')
    await expect(
      wtRpc('agents.createSession', { projectId: '../escaped', cwd: repo, tool: 'claude', worktree: true }),
    ).rejects.toThrow(/project id/i)
    expect(existsSync(escaped)).toBe(false)
    // The same holds for a caller that bypasses RPC — the code that builds the path filters it itself.
    await expect(
      wtMgr.starts.createSession({ projectId: '../escaped', cwd: repo, tool: 'claude', worktree: true, permissionPreset: 'ask' }),
    ).rejects.toThrow(/Not a project id/)
    expect(existsSync(escaped)).toBe(false)
    const branches = execFileSync('git', ['branch', '--list', 'centralu/*'], { cwd: repo, encoding: 'utf8' })
    expect(branches).toBe('') // No branch is left behind either — the block happens before git.
  })

  it('returns to the same worktree even after turning the app off and on and resuming', async () => {
    const s = await create(true)
    const path = s.worktree!.path

    // Simulates a host restart — calling resume on an already-live session does nothing.
    const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
    const restarted = testHost(store, adapters, () => {}, undefined, { worktreeRoot: wtRoot })
    // Not the real gh, like every other manager here (#368; why: 'remembers the worktree even after the host restarts')
    restarted.merges.prLookup = async () => null
    const restartedRpc = createRpcHandler(restarted, adapters)
    adapter.lastCwd = null

    await restartedRpc('agents.resumeSession', { sessionId: s.id })

    // Falling back to the project path here would quietly break isolation — the user would still believe they
    // were isolated.
    expect(adapter.lastCwd).toBe(path)
    expect(adapter.lastCwd).not.toBe(repo)
  })

  /*
   * Catch-up also reads from the same worktree (M4 P-6). The real SDK finds this history even
   * when asked by the project path, by running `git worktree list` (measured with 0.3.263) — so
   * this is a mismatch that has been invisible to users so far. This test does not rely on that
   * extra: it uses a fake without it to measure "it asks by the session's cwd."
   */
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
    /*
     * Not the real gh (#368). A manager that comes up with a worktree session checks for its merge at once and does
     * not wait for it (#69), and that check ends in `gh pr view` in the repository. On windows-2022 that gh took 10 s,
     * holding the repository as its working directory the whole time, so the cleanup's rm met EBUSY until it exited
     * and the hook ran out of time; 'returns to the same worktree…' above failed the same way. Set before anything
     * awaits, which is before the check reaches gh.
     */
    restarted.merges.prLookup = async () => null
    const found = restarted.table.listSessions().find((x) => x.id === s.id)

    // base (the merge-detection baseline from #69) also survives a restart — losing it drops that session out
    // of automatic detection.
    expect(found?.worktree).toEqual({ path, branch: s.worktree!.branch, base: s.worktree!.base })
  })

  it('does not create one and states the reason when it is not a git repository', async () => {
    const plainDir = join(root, 'not-a-repo')
    mkdirSync(plainDir)
    const p2 = (await wtRpc('projects.add', { path: plainDir })) as { id: string }

    await expect(
      wtRpc('agents.createSession', { projectId: p2.id, cwd: plainDir, tool: 'claude', worktree: true }),
    ).rejects.toThrow(/git repository/i)

    // **It does not quietly fall back to the original directory** — that would be the worst possible outcome
    // for this feature.
    expect(wtMgr.table.listSessions().some((x) => x.projectId === p2.id)).toBe(false)
  })

  it('leaves no worktree behind when the tool fails to start', async () => {
    adapter.failCreate = 'claude is not installed'
    await expect(create(true)).rejects.toThrow()

    // Since the session was never even saved, anything left here becomes an orphan nobody can find.
    const left = existsSync(join(wtRoot, project.id)) ? readdirSync(join(wtRoot, project.id)) : []
    expect(left).toEqual([])
  })

  it('leaves no branch behind when the tool fails to start — fixed, the same name can be reused (#167)', async () => {
    const branches = () =>
      execFileSync('git', ['branch', '--format=%(refname:short)'], { cwd: repo }).toString().split('\n').filter(Boolean)
    adapter.failCreate = 'claude is not installed'
    const named = { projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat-login' }
    await expect(wtRpc('agents.createSession', named)).rejects.toThrow(/not installed/)
    // The unnamed path must not pile up a centralu/… branch for every failure.
    await expect(create(true)).rejects.toThrow(/not installed/)
    expect(branches()).toEqual(['main'])

    adapter.failCreate = null
    const s = (await wtRpc('agents.createSession', named)) as SessionInfo
    expect(s.worktree?.branch).toBe('feat-login')
  })

  /*
   * #774: a step after `git worktree add` that throws, before any session owns the worktree. It must not leave the folder and
   * its branch with nothing pointing at them: the cleanup around the adapter's start does not cover this step, and this pins
   * the one that does.
   */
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
        // The start's fact (W20 "with its cause"): the agent is told the step and the cause, not the window's sentence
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

  // #841 item 3: setup failures were in host.log only, so the person and the agent met them as a failing command later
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
    // A setup that did everything says nothing
    store.projects.setWorktreeSetup(project.id, { command: '', copyFiles: [] })
    const clean = await create(true)
    expect(events.some((e) => e.type === 'notice' && e.sessionId === clean.id && e.label === 'worktree setup')).toBe(false)
  })

  // #1488: the answer names the base for a caller that cannot see the host (a linked machine's hub), and the person is told of a fallback
  it('the answer names the base the worktree forked from, and the session says when the remote could not be fetched', async () => {
    const plain = (await wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat-base-a' })) as SessionInfo & { worktreeBase?: string }
    expect(plain.worktreeBase).toContain(plain.worktree!.base!.slice(0, 9))
    // No remote: nothing the person can fix, so nothing is said in the session
    expect(events.some((e) => e.type === 'notice' && e.sessionId === plain.id && e.label === 'worktree setup')).toBe(false)
    execFileSync('git', ['remote', 'add', 'origin', join(wtRoot, 'gone.git')], { cwd: repo })
    const fell = (await wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat-base-b' })) as SessionInfo & { worktreeBase?: string }
    expect(fell.worktreeBase).toContain('Could not fetch origin')
    const notice = events.find((e) => e.type === 'notice' && e.sessionId === fell.id && e.label === 'worktree setup')
    expect(notice && 'text' in notice ? notice.text : '').toBe(fell.worktreeBase)
    // A branch already here, taken as it is because its remote could not be read: the same notice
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
    /*
     * Unreadable. Windows ignores chmod's mode bits, so there the file is held open with an exclusive lock instead,
     * which every other open refuses (#14).
     */
    // 0x10000000 is libuv's UV_FS_O_EXLOCK (sharing mode 0), which Node's fs.constants does not export. Measured on
    // Windows 11 (2026-10-05): with it held, copyFileSync fails with EBUSY and cpSync with EPIPE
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
      // This checks a case where the copy actually failed — a quietly successful copy would make this test
      // say nothing.
      expect(logged.mock.calls.some(([line]) => String(line).startsWith('[worktree] copy failed: node_modules'))).toBe(true)
      expect(events.some((e) => e.type === 'notice' && e.sessionId === s.id && e.text.includes('copy failed: node_modules'))).toBe(true)
    } finally {
      logged.mockRestore()
      if (locked !== null) closeSync(locked)
      else chmodSync(join(nm, 'zzz', 'secret'), 0o644)
    }
  })

  /*
   * #561 part 3: the worktree manager was folded into ordinary sessions. A worktree session the person makes stands on its own;
   * it does not hang under a manager made for it (#69). Only one a session started hangs under it.
   */
  it('a worktree session the person makes stands on its own: no manager is made for it', async () => {
    const isolated = await create(true)
    expect(isolated.parentSessionId).toBeNull()
    expect(wtMgr.table.listSessions().map((x) => x.name)).not.toContain('Worktree manager')
    expect(wtMgr.tools.roleOf(isolated.id)).toBe('session')
    const parent = await create(false)
    const child = await wtMgr.starts.createSession({ projectId: project.id, cwd: repo, tool: 'claude', permissionPreset: 'ask', worktree: true, askedBy: parent.id })
    expect(child.parentSessionId).toBe(parent.id)
    // Having a worktree child no longer turns a session into anything else
    expect(wtMgr.tools.roleOf(parent.id)).toBe('session')
  })

  it('choosing a branch name makes it both the branch name and the session name (#69)', async () => {
    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/login-fix',
    })) as SessionInfo

    expect(s.worktree?.branch).toBe('feat/login-fix')
    expect(s.name).toBe('feat/login-fix')
    // If auto-naming overwrote it, the branch and session names would diverge — the branch name is the sole
    // identifier.
    expect(s.autoNamed).toBe(false)
    // The branch was actually checked out.
    const head = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: s.worktree!.path, encoding: 'utf8',
    }).trim()
    expect(head).toBe('feat/login-fix')
  })

  it('can choose where to branch off (user feedback 2026-09-07) — from that branch, not the trunk or HEAD', async () => {
    // Set up a branch that holds a different commit from main.
    execFileSync('git', ['checkout', '-q', '-b', 'release'], { cwd: repo })
    writeFileSync(join(repo, 'only-on-release.txt'), 'x\n')
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'release'], { cwd: repo })
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: repo })

    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBase: 'release',
    })) as SessionInfo

    // The evidence is a file — a file that exists only on release is present in the new worktree.
    expect(existsSync(join(s.worktree!.path, 'only-on-release.txt'))).toBe(true)
  })

  /*
   * #1662: a pull request's branch handed to a new session, while an archived session's worktree may still hold it and
   * the local branch may be behind the remote. A bare repository stands for the remote; `other` is another clone.
   */
  describe('a branch that is already there (#1662)', () => {
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'maintenance.auto=false', ...args], { cwd, encoding: 'utf8' }).trim()
    const commit = (cwd: string, file: string) => {
      writeFileSync(join(cwd, file), `${file}\n`)
      git(cwd, 'add', '.')
      git(cwd, 'commit', '-qm', file)
      return git(cwd, 'rev-parse', 'HEAD')
    }
    let other = ''
    beforeEach(() => {
      git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
      git(repo, 'remote', 'add', 'origin', join(root, 'origin.git'))
      git(repo, 'push', '-q', 'origin', 'main')
      git(root, 'clone', '-q', join(root, 'origin.git'), 'other')
      other = join(root, 'other')
      // What an install adds is ignored, as in a real project: it is not an uncommitted change
      writeFileSync(join(repo, '.git', 'info', 'exclude'), 'node_modules\n')
    })
    const start = (branch: string) =>
      wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: branch }) as Promise<SessionInfo>
    const headOf = (s: SessionInfo) => git(s.worktree!.path, 'rev-parse', 'HEAD')
    /** A session on `branch` with one commit pushed, then archived with its worktree kept */
    const archived = async (branch: string) => {
      const s = await start(branch)
      commit(s.worktree!.path, `${branch.replace('/', '-')}.txt`)
      git(s.worktree!.path, 'push', '-q', 'origin', branch)
      await wtRpc('agents.deleteSession', { sessionId: s.id })
      expect(existsSync(s.worktree!.path)).toBe(true)
      return s
    }

    it('a branch only the remote has: the worktree starts on its head and tracks it', async () => {
      git(other, 'checkout', '-q', '-b', 'pr/remote')
      const tip = commit(other, 'remote.txt')
      git(other, 'push', '-q', 'origin', 'pr/remote')

      const s = await start('pr/remote')
      expect(headOf(s)).toBe(tip)
      expect(git(s.worktree!.path, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/pr/remote')
    })

    it("takes over an archived session's clean worktree, long paths and junctions in it, and moves a local branch behind to the remote's head", async () => {
      const old = await archived('pr/behind')
      // An install in the old worktree: a path past 260 characters and a junction leading out of it
      let deep = join(old.worktree!.path, 'node_modules', '.pnpm')
      for (let i = 0; i < 12; i++) deep = join(deep, `segment-${i}-abcdefghijklmnopqrst`)
      mkdirSync(deep, { recursive: true })
      writeFileSync(join(deep, 'index.js'), 'x')
      mkdirSync(join(root, 'outside'))
      writeFileSync(join(root, 'outside', 'keep.txt'), 'kept')
      symlinkSync(join(root, 'outside'), join(old.worktree!.path, 'node_modules', 'away'), 'junction')
      git(other, 'fetch', '-q', 'origin')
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
      git(other, 'fetch', '-q', 'origin')
      git(other, 'checkout', '-q', 'pr/rebased')
      git(other, 'commit', '-q', '--amend', '-m', 'rebased')
      git(other, 'push', '-q', '--force', 'origin', 'pr/rebased')
      const tip = git(other, 'rev-parse', 'HEAD')

      const s = await start('pr/rebased')
      expect(headOf(s)).toBe(tip)
      expect(existsSync(old.worktree!.path)).toBe(false)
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
      const helper = await wtMgr.starts.createSession({ projectId: project.id, cwd: s.worktree!.path, tool: 'claude', permissionPreset: 'ask', askedBy: s.id })
      wtMgr.sessionSettings.rename(helper.id, 'helper')
      await wtRpc('agents.deleteSession', { sessionId: s.id })

      await expect(start('pr/occupied')).rejects.toThrow(/"helper" working in it/)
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
      await wtRpc('agents.deleteSession', { sessionId: old.id })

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

  // #1118: reading the fork point now throws git's own error, which escaped without saying what failed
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

  it("the name is the branch even when unspecified — 'New session' is a blank, not a name", async () => {
    const s = await create(true)
    expect(s.name).toBe(s.worktree!.branch)
    // It remains eligible for auto-naming — once the first message arrives, a meaningful name takes this
    // spot.
    expect(s.autoNamed).toBe(true)
  })

  it('refuses something that cannot be a branch name — git is the judge', async () => {
    await expect(
      wtRpc('agents.createSession', {
        projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'bad..name',
      }),
    ).rejects.toThrow(/Not a valid branch name/)
    // If it was refused, neither the worktree nor the session is left behind.
    expect(wtMgr.table.listSessions().filter((x) => x.worktree).length).toBe(0)
  })
})
