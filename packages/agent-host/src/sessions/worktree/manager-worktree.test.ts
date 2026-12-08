/**
 * HostSessionManager through RPC with an in-memory adapter: worktree sessions.
 * Shared fakes and the world each test starts from are in manager.test-helpers.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  renameSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import type { NormalizedEvent, SessionInfo, ToolName, TrashedSession } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { worktreeRecoveryDir } from './worktree-recovery.js'
import { Store } from '../../dev-services/store.js'
import { HostSessionManager } from '../../host-session-manager.js'
import { createRpcHandler } from '../../rpc.js'
import { CwdFiledAdapter, FakeAdapter, managerWorld, wtRow } from '../manager.test-helpers.js'
import { trustedProject } from '../trusted-project.test-helpers.js'
import { itSymlink, linkDir } from '../../link.test-helpers.js'
import { removeTree } from '../../temp-dir.test-helpers.js'
import { useWarmProcessTable } from '../../os/process-table.test-helpers.js'

// Its stops read the process table on Windows, as a host's do: with the host's warm reader (#2178)
useWarmProcessTable()

let store: Store
let adapter: FakeAdapter
let events: NormalizedEvent[]
let rpc: ReturnType<typeof createRpcHandler>

beforeEach(() => {
  ;({ store, adapter, events, rpc } = managerWorld())
})

const addProject = () => trustedProject(rpc, tmpdir())

describe('worktree sessions', () => {
  let root = ''
  let repo = ''
  let wtRoot = ''
  let wtMgr: HostSessionManager
  let wtRpc: ReturnType<typeof createRpcHandler>
  let project: { id: string; path: string }

  // The repository every test starts from, made once and copied: a `git init` and a commit per test were most of the setup
  let template = ''
  beforeAll(() => {
    template = mkdtempSync(join(tmpdir(), 'cc-mgr-wt-template-'))
    execFileSync('git', ['init', '-q', '-b', 'main', template], { cwd: template })
    // Byte-level recovery assertions use a deterministic Git policy, independent of the runner's global config.
    execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: template })
    writeFileSync(join(template, 'a.txt'), 'hello\n')
    execFileSync('git', ['add', '.'], { cwd: template })
    // No detached `git maintenance run --auto` after the commit (#368): see the cleanup section
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'maintenance.auto=false', 'commit', '-qm', 'init'], { cwd: template })
  })
  afterAll(() => removeTree(template))

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'cc-mgr-wt-'))
    repo = join(root, 'repo')
    wtRoot = join(root, 'worktrees')
    cpSync(template, repo, { recursive: true })

    const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
    wtMgr = new HostSessionManager(store, adapters, (e) => events.push(e), undefined, { worktreeRoot: wtRoot })
    // Default to "unknown" — calling the real gh would make the test depend on whether gh is installed on
    // this machine (#76 stage 3).
    wtMgr.prLookup = async () => null
    wtRpc = createRpcHandler(wtMgr, adapters)
    project = (await wtRpc('projects.add', { path: repo })) as { id: string; path: string }
    // A worktree is only made in a trusted project (#407)
    await wtRpc('projects.setTrusted', { projectId: project.id, trusted: true })
  })

  const create = (worktree: boolean) =>
    wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree }) as Promise<SessionInfo>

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
    const restarted = new HostSessionManager(store, adapters, () => {}, undefined, { worktreeRoot: wtRoot })
    // Not the real gh, like every other manager here (#368; why: 'remembers the worktree even after the host restarts')
    restarted.prLookup = async () => null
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
    const first = new HostSessionManager(store, adapters, () => {}, undefined, { worktreeRoot: wtRoot })
    first.prLookup = async () => null
    const s = (await createRpcHandler(first, adapters)('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true,
    })) as SessionInfo
    await first.tenure.disposeAll()

    a.toolHistory = [{ role: 'user', text: 'something said in the worktree terminal' }]
    const restarted = new HostSessionManager(store, adapters, () => {}, undefined, { worktreeRoot: wtRoot })
    restarted.prLookup = async () => null
    await restarted.processes.resumeSession(s.id)

    const texts = store.messages.loadMessages(s.id, 200).map((r) => (r.payload as { text?: string }).text)
    expect(texts).toContain('something said in the worktree terminal')
    expect(a.readFrom).toEqual([s.worktree!.path])
  })

  it('remembers the worktree even after the host restarts', async () => {
    const s = await create(true)
    const path = s.worktree!.path

    const restarted = new HostSessionManager(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), () => {}, undefined, { worktreeRoot: wtRoot })
    /*
     * Not the real gh (#368). A manager that comes up with a worktree session checks for its merge at once and does
     * not wait for it (#69), and that check ends in `gh pr view` in the repository. On windows-2022 that gh took 10 s,
     * holding the repository as its working directory the whole time, so the cleanup's rm met EBUSY until it exited
     * and the hook ran out of time; 'returns to the same worktree…' above failed the same way. Set before anything
     * awaits, which is before the check reaches gh.
     */
    restarted.prLookup = async () => null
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
      const next = new HostSessionManager(store, adapters, (e) => events.push(e), undefined, { worktreeRoot: join(root, 'data', 'worktrees') })
      next.prLookup = async () => null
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

  it('provisioning (#69): files get copied, and setup runs inside the worktree with deterministic variables', async () => {
    // A gitignored file — the kind that git worktree add never brings along.
    writeFileSync(join(repo, '.env.local'), 'SECRET=1\n')
    store.projects.setWorktreeSetup(project.id, {
      // The setup command runs in the platform's shell: cmd.exe on Windows, where a variable is %NAME% (agent-host/host-process.md)
      command:
        process.platform === 'win32'
          ? 'echo %CENTRALU_WORKTREE%:%CENTRALU_WORKTREE_INDEX%> setup-ran.txt'
          : 'echo "$CENTRALU_WORKTREE:$CENTRALU_WORKTREE_INDEX" > setup-ran.txt',
      copyFiles: ['.env.local'],
    })

    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/provisioned',
    })) as SessionInfo

    // Copy: the contents of .env crossed over by our own hand, not through git.
    expect(readFileSync(join(s.worktree!.path, '.env.local'), 'utf8')).toBe('SECRET=1\n')
    // Setup: ran inside the worktree, receiving the branch name and index as environment variables.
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

  // #2610: provisioning shares one deadline, so start_agent can still say whether its child exists
  it('a setup command with no time left is not run, and the session is told', async () => {
    store.projects.setWorktreeSetup(project.id, { command: 'echo ran> setup-ran.txt', copyFiles: [] })
    const now = Date.now.bind(Date)
    let spent = 0
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + spent)
    // The deadline is set before the settings are read: from then on, provisioning's time is spent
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

  /*
   * #95: the escape check was a string comparison. Even when `.env` was a symlink pointing
   * outside, it passed because textually it looked like it was inside the project, and
   * `cp -Rc` carried the link across as a link, leaving a window open in the worktree. To the
   * agent it looks like an ordinary `.env` inside its own tree.
   */
  itSymlink('a link pointing outside is not copied — judged by its resolved location, not its text (#95)', async () => {
    const secret = join(root, 'id_rsa')
    writeFileSync(secret, 'ssh-private-key\n')
    symlinkSync(secret, join(repo, '.env'))
    store.projects.setWorktreeSetup(project.id, { command: '', copyFiles: ['.env'] })

    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/planted',
    })) as SessionInfo

    // Neither the link nor whatever it points to should exist in the worktree.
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

    // The tree crosses over; only the window gets closed — one oddity does not cause the whole of
    // node_modules to be discarded.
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
    // Evidence of isolation: editing it in the worktree does not move the original.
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
    // For isolation to hold, the link must point **inside this worktree**, not the original repository.
    expect(realpathSync(farmed).startsWith(realpathSync(s.worktree!.path))).toBe(true)
  })

  itSymlink('does not step through a link on the worktree side and write outside — the destination is checked at every level too (#95)', async () => {
    // The repository tracks a symlink: a new worktree checks it out as a link too.
    const outside = join(root, 'elsewhere')
    mkdirSync(outside)
    symlinkSync(outside, join(repo, 'out'))
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'link'], { cwd: repo })
    // On the project side, the same name is a real directory — the copy source is safely inside the project.
    rmSync(join(repo, 'out'))
    mkdirSync(join(repo, 'out'))
    writeFileSync(join(repo, 'out', 'app.env'), 'SECRET=1\n')
    store.projects.setWorktreeSetup(project.id, { command: '', copyFiles: ['out/app.env'] })

    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/dst-link',
    })) as SessionInfo

    expect(s.worktree).not.toBeNull()
    // The secret must not land in a directory outside the worktree.
    expect(existsSync(join(outside, 'app.env'))).toBe(false)
  })

  it('merge detection (#69): only a branch that landed in the trunk becomes merged, not a freshly created one', async () => {
    const fresh = await create(true)
    const worked = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/done',
    })) as SessionInfo

    // Work on the branch (commit), then merge into the trunk (main) — all done as if from the terminal.
    writeFileSync(join(worked.worktree!.path, 'work.txt'), 'done\n')
    const g = (dir: string, args: string[]) =>
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir })
    g(worked.worktree!.path, ['add', '.'])
    g(worked.worktree!.path, ['commit', '-qm', 'work'])
    g(repo, ['merge', '-q', '--no-ff', 'feat/done'])

    await wtMgr.merges.refreshMergedWorktrees(project.id)

    const after = new Map(wtMgr.table.listSessions().map((x) => [x.id, x]))
    expect(after.get(worked.id)?.worktreeMerged).toBe(true)
    // A freshly created (unworked) branch is an ancestor of HEAD but not merged — the recorded base is what
    // makes the distinction.
    expect(after.get(fresh.id)?.worktreeMerged).toBe(false)
    // The event fired too — the basis for the screen's badge.
    expect(events.some((e) => e.type === 'worktree_merged' && e.sessionId === worked.id)).toBe(true)
  })

  /*
   * #76 stage 3: a squash merge cannot be detected locally (measured, in git.ts), so the PR state
   * fills the gap. A situation where there is no trace of a merge locally at all, and only the PR
   * is MERGED — GitHub's default outcome.
   */
  it('PR merge detection (#76): the PR state catches a squash merge local git cannot see', async () => {
    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/squashed',
    })) as SessionInfo

    const asked: string[] = []
    wtMgr.prPollMs = 0
    wtMgr.prLookup = async (_cwd, branch) => {
      asked.push(branch)
      return { number: 7, state: 'merged', url: 'https://github.com/x/y/pull/7' }
    }

    await wtMgr.merges.refreshMergedWorktrees(project.id)

    // What was asked about is that branch — a PR for a different branch must not get attached to this
    // session.
    expect(asked).toContain('feat/squashed')
    const after = wtMgr.table.listSessions().find((x) => x.id === s.id)!
    expect(after.worktreeMerged).toBe(true)
    expect(after.worktreePr).toEqual({ number: 7, state: 'merged', url: 'https://github.com/x/y/pull/7' })
    // Both events fire: the basis for the chip (worktree_pr) and the basis for the badge (worktree_merged).
    expect(events.some((e) => e.type === 'worktree_pr' && e.sessionId === s.id)).toBe(true)
    expect(events.some((e) => e.type === 'worktree_merged' && e.sessionId === s.id)).toBe(true)
  })

  it('an open PR only lights up the chip — not merged. It becomes merged once the state changes (#76)', async () => {
    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/reviewing',
    })) as SessionInfo

    wtMgr.prPollMs = 0
    let state: 'open' | 'merged' = 'open'
    wtMgr.prLookup = async () => ({ number: 3, state, url: 'https://github.com/x/y/pull/3' })

    await wtMgr.merges.refreshMergedWorktrees(project.id)
    let after = wtMgr.table.listSessions().find((x) => x.id === s.id)!
    expect(after.worktreePr?.state).toBe('open')
    // Open is not yet a conclusion — reading it as merged here would make a branch under review look "done."
    expect(after.worktreeMerged).toBe(false)

    state = 'merged'
    await wtMgr.merges.refreshMergedWorktrees(project.id)
    after = wtMgr.table.listSessions().find((x) => x.id === s.id)!
    expect(after.worktreeMerged).toBe(true)
    // Only a state change becomes an event: one open + one merged — broadcasting the same answer on every
    // sweep would be a storm.
    expect(events.filter((e) => e.type === 'worktree_pr' && e.sessionId === s.id).length).toBe(2)
  })

  it('a reorder during a merge sweep checks each session once (#1143: the sessions are sorted in place)', async () => {
    const a = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/sweep-a',
    })) as SessionInfo
    const b = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/sweep-b',
    })) as SessionInfo

    wtMgr.prPollMs = 0
    const asked: string[] = []
    wtMgr.prLookup = async (_cwd, branch) => {
      asked.push(branch)
      // The person drags the sidebar while the sweep waits on gh for the first session
      if (asked.length === 1) wtMgr.layout.reorderSessions(project.id, [b.id, a.id])
      return null
    }

    await wtMgr.merges.refreshMergedWorktrees(project.id)

    expect([...asked].sort()).toEqual(['feat/sweep-a', 'feat/sweep-b'])
  })

  it('asks only once if gh is missing, and does not ask again within the TTL (#76)', async () => {
    await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/no-gh',
    })

    // TTL: consecutive sweeps within the default period do not call gh again — this path runs every time a
    // turn ends.
    let calls = 0
    wtMgr.prLookup = async () => {
      calls++
      return null
    }
    await wtMgr.merges.refreshMergedWorktrees(project.id)
    await wtMgr.merges.refreshMergedWorktrees(project.id)
    expect(calls).toBe(1)

    // The answer that gh itself does not exist (ENOENT) does not change for the life of the process — the
    // switch stays off.
    wtMgr.prPollMs = 0
    let enoentCalls = 0
    wtMgr.prLookup = async () => {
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
    wtMgr.prPollMs = 0
    wtMgr.prLookup = async () => ({ number: 9, state: 'open', url: 'https://github.com/x/y/pull/9' })
    await wtMgr.merges.refreshMergedWorktrees(project.id)
    expect(checked()).toEqual(expect.arrayContaining([gone.id, landed.id]))

    await wtRpc('agents.deleteSession', { sessionId: gone.id })
    expect(checked()).not.toContain(gone.id)

    wtMgr.prLookup = async () => ({ number: 9, state: 'merged', url: 'https://github.com/x/y/pull/9' })
    await wtMgr.merges.refreshMergedWorktrees(project.id)
    expect(wtMgr.table.listSessions().find((x) => x.id === landed.id)?.worktreeMerged).toBe(true)
    expect(checked()).not.toContain(landed.id)
  })

  describe('a recovery snapshot an earlier build kept goes with its entry, and a crashed purge is repaired (#608, #647)', () => {
    const makeChild = async (branch: string) => {
      const parent = await create(false)
      const s = await wtMgr.starts.createSession({
        projectId: project.id, cwd: repo, tool: 'claude', permissionPreset: 'ask', worktree: true, worktreeBranch: branch, askedBy: parent.id,
      })
      return { s }
    }
    /** `sessions archive` as the agent calls it: the role table decides who may */
    const archiveBy = (s: SessionInfo, by: string) => wtMgr.assistantSlot.runCentraluTool(by, 'sessions', { action: 'archive', args: { sessionId: s.id } })
    /**
     * A recovery snapshot an earlier build kept for an archived child (#608): capture ended with the agent's removal of its
     * worktree child (#2682), so the test archives the child and plants the folder that build left
     */
    const archivedWithSnapshot = async (s: SessionInfo) => {
      await wtMgr.archive.trash.trashSession(s.id)
      const dir = join(worktreeRecoveryDir(s.id), randomUUID())
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'snapshot.json'), '{}')
      writeFileSync(join(dir, '0.patch'), Buffer.alloc(200))
      return dir
    }
    /** What the recovery folder holds under a session's id: its own folder, or one a purge moved aside (`<id>.purging-…`) */
    const recoveryLeft = (id: string) => readdirSync(join(worktreeRecoveryDir(id), '..')).filter((name) => name.startsWith(id))

    it('a purge removes the recovery folder once the rows are gone, and leaves nothing aside (#647)', async () => {
      const { s } = await makeChild('feat/purge-done')
      await archivedWithSnapshot(s)
      await wtMgr.archive.purgeSession(s.id)
      expect(store.trash.isTrashed(s.id)).toBe(false)
      expect(recoveryLeft(s.id)).toEqual([])
    })

    it("a purge waits for the start's repair of a folder a crashed purge left aside, so the folder never outlives its entry (#647)", async () => {
      const { s } = await makeChild('feat/purge-after-repair')
      await archivedWithSnapshot(s)
      renameSync(worktreeRecoveryDir(s.id), `${worktreeRecoveryDir(s.id)}.purging-1`)
      await wtMgr.tenure.disposeAll()
      // The next start's repair, held until the test lets it go
      const recoveryModule = await import('./worktree-recovery.js')
      const repair = recoveryModule.repairWorktreeRecoveryRemovals
      let release = () => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      vi.spyOn(recoveryModule, 'repairWorktreeRecoveryRemovals').mockImplementationOnce(async (trashed) => {
        await held
        await repair(trashed)
      })
      const rows = vi.spyOn(store.trash, 'purgeSession')
      const next = new HostSessionManager(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), (e) => events.push(e), undefined, { worktreeRoot: wtRoot })
      try {
        const purge = next.archive.purgeSession(s.id)
        // Every step a purge takes without the repair is done within this turn; the rows are still there
        await new Promise((resolve) => setImmediate(resolve))
        expect(rows).not.toHaveBeenCalled()
        release()
        await purge
        expect(store.trash.isTrashed(s.id)).toBe(false)
        expect(recoveryLeft(s.id)).toEqual([])
      } finally {
        rows.mockRestore()
        await next.tenure.disposeAll()
      }
    })

    it('keeps the recovery entry retryable if its files cannot be removed', async () => {
      const { s } = await makeChild('feat/purge-error')
      const dir = await archivedWithSnapshot(s)
      const recoveryModule = await import('./worktree-recovery.js')
      const cleanup = vi.spyOn(recoveryModule, 'stageWorktreeRecoveryRemoval').mockRejectedValueOnce(new Error('cannot remove recovery files'))
      const result = await wtMgr.archive.trash.emptyTrash()
      expect(result.purged).toBe(0)
      expect(result.failed[0]!.error).toContain('cannot remove recovery files')
      expect(store.trash.isTrashed(s.id)).toBe(true)
      expect(existsSync(dir)).toBe(true)
      cleanup.mockRestore()
      expect(await wtMgr.archive.trash.emptyTrash()).toEqual({ purged: 1, failed: [] })
    })

    it('keeps the recovery files and the session archive entry when the database step of a purge fails (#647)', async () => {
      const { s } = await makeChild('feat/purge-db-error')
      const dir = await archivedWithSnapshot(s)
      const purge = vi.spyOn(store.trash, 'purgeSession').mockRejectedValueOnce(new Error('database locked'))
      await expect(wtMgr.archive.purgeSession(s.id)).rejects.toThrow('database locked')
      purge.mockRestore()
      expect(store.trash.isTrashed(s.id)).toBe(true)
      expect(existsSync(dir)).toBe(true)
      expect((await wtMgr.archive.archived()).sessions.find((t) => t.id === s.id)!.bytes).toBeGreaterThan(100)
      expect(await wtMgr.archive.trash.emptyTrash()).toEqual({ purged: 1, failed: [] })
      expect(existsSync(worktreeRecoveryDir(s.id))).toBe(false)
    })

    it('puts recovery folders a crashed purge left aside back at the next start, and removes those of purged entries (#647)', async () => {
      const kept = await makeChild('feat/purge-crash-kept')
      const keptDir = await archivedWithSnapshot(kept.s)
      const gone = await makeChild('feat/purge-crash-gone')
      await archivedWithSnapshot(gone.s)
      // A crash between the move aside and the database step, and one after it
      renameSync(worktreeRecoveryDir(kept.s.id), `${worktreeRecoveryDir(kept.s.id)}.purging-1`)
      renameSync(worktreeRecoveryDir(gone.s.id), `${worktreeRecoveryDir(gone.s.id)}.purging-2`)
      await store.trash.purgeSession(gone.s.id)
      await wtMgr.tenure.disposeAll()
      const next = new HostSessionManager(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), (e) => events.push(e), undefined, { worktreeRoot: wtRoot })
      try {
        await vi.waitFor(() => expect(existsSync(`${worktreeRecoveryDir(gone.s.id)}.purging-2`)).toBe(false))
        await vi.waitFor(() => expect(existsSync(keptDir)).toBe(true))
        expect(existsSync(`${worktreeRecoveryDir(kept.s.id)}.purging-1`)).toBe(false)
      } finally {
        await next.tenure.disposeAll()
      }
    })

    it('says so when the recovery folder cannot be put back after a failed purge, and repairs it at the next start (#647)', async () => {
      const { s } = await makeChild('feat/purge-abort-error')
      const dir = await archivedWithSnapshot(s)
      const recoveryModule = await import('./worktree-recovery.js')
      const stage = recoveryModule.stageWorktreeRecoveryRemoval
      vi.spyOn(recoveryModule, 'stageWorktreeRecoveryRemoval').mockImplementationOnce(async (id) => {
        const removal = await stage(id)
        return { ...removal, abort: async () => { throw new Error('folder locked') } }
      })
      vi.spyOn(store.trash, 'purgeSession').mockRejectedValueOnce(new Error('database locked'))
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        await expect(wtMgr.archive.purgeSession(s.id)).rejects.toThrow('database locked')
        expect(log).toHaveBeenCalledWith(expect.stringContaining('could not be put back after a failed purge'))
      } finally {
        log.mockRestore()
      }
      expect(store.trash.isTrashed(s.id)).toBe(true)
      expect(existsSync(worktreeRecoveryDir(s.id))).toBe(false)
      await wtMgr.tenure.disposeAll()
      const next = new HostSessionManager(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), (e) => events.push(e), undefined, { worktreeRoot: wtRoot })
      try {
        await vi.waitFor(() => expect(existsSync(dir)).toBe(true))
      } finally {
        await next.tenure.disposeAll()
      }
    })

    it('of the sessions, only the one that started it cleans it up, and a session the person made is none of theirs to archive', async () => {
      const { s } = await makeChild('feat/not-yours')
      const other = await create(false)
      const r = await archiveBy(s, other.id)
      expect(r).toMatchObject({ isError: true, text: expect.stringContaining(', not by you. You can archive only sessions you started.') })
      expect(existsSync(s.worktree!.path)).toBe(true)
      const own = await create(true)
      const mine = await archiveBy(own, other.id)
      expect(mine.isError).toBe(true)
      expect(existsSync(own.worktree!.path)).toBe(true)
      expect(store.trash.isTrashed(own.id)).toBe(false)
    })
  })

  // The worktree manager's dialog was where the trunk was chosen; it is chosen on its own now (#561 part 3)
  it('sets the trunk on its own', async () => {
    await wtRpc('worktrees.setTrunk', { projectId: project.id, baseBranch: 'main' })
    expect(store.projects.worktreeTrunk(project.id)).toBe('main')
    await expect(wtRpc('worktrees.setTrunk', { projectId: project.id, baseBranch: 'no..dots' })).rejects.toThrow(/Not a branch name/)
    expect(wtMgr.table.listSessions()).toEqual([])
  })

  /*
   * What holding the trunk actually means (#76). Merge judgment must not waver even after the person switches the root to a
   * different branch — the baseline is not whatever HEAD happens to be, as its meaning would quietly shift.
   */
  it('a merge is still detected even when the root sits on another branch, as long as the trunk is fixed (#76)', async () => {
    await wtMgr.projects.registry.setWorktreeTrunk(project.id, 'main')
    const worked = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/trunked',
    })) as SessionInfo

    const g = (dir: string, args: string[]) =>
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir })
    writeFileSync(join(worked.worktree!.path, 'trunked.txt'), 'x\n')
    g(worked.worktree!.path, ['add', '.'])
    g(worked.worktree!.path, ['commit', '-qm', 'trunked'])
    g(repo, ['merge', '-q', '--no-ff', 'feat/trunked'])
    // After merging, the person moves the root elsewhere — if the baseline were HEAD, the judgment would flip
    // here.
    g(repo, ['checkout', '-q', '-b', 'somewhere-else', 'HEAD~1'])

    await wtMgr.merges.refreshMergedWorktrees(project.id)

    expect(wtMgr.table.listSessions().find((s) => s.id === worked.id)?.worktreeMerged).toBe(true)
  })

  /*
   * #76: copy candidates are **the things git ignores** — the exact things missing from a new
   * worktree. A directory ignored in its entirety is folded to one line (expanding it would turn
   * the list into noise), and .DS_Store is excluded.
   */
  it('points out gitignored entries as copy candidates — a directory is folded to one line (#76)', async () => {
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n.env.local\n')
    mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true })
    writeFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'x\n')
    writeFileSync(join(repo, '.env.local'), 'SECRET=1\n')
    writeFileSync(join(repo, '.DS_Store'), 'junk\n')

    const entries = await wtMgr.projects.files.gitIgnoredEntries(project.id)
    const paths = entries.map((e) => e.path)

    expect(paths).toContain('node_modules/') // One line, not its individual files.
    expect(paths).toContain('.env.local')
    expect(paths.some((p) => p.includes('node_modules/pkg'))).toBe(false)
    expect(paths.some((p) => p.endsWith('.DS_Store'))).toBe(false)
  })

  it('copying tries clone first and falls back to a plain copy — either way the content is the same (#76)', async () => {
    // Checks that the whole directory is copied (the clone path must do what the old cpSync did).
    mkdirSync(join(repo, 'vendor', 'deep'), { recursive: true })
    writeFileSync(join(repo, 'vendor', 'deep', 'blob.bin'), 'payload\n')
    store.projects.setWorktreeSetup(project.id, { command: '', copyFiles: ['vendor'] })

    const s = (await wtRpc('agents.createSession', {
      projectId: project.id, cwd: repo, tool: 'claude', worktree: true, worktreeBranch: 'feat/cloned',
    })) as SessionInfo

    expect(readFileSync(join(s.worktree!.path, 'vendor', 'deep', 'blob.bin'), 'utf8')).toBe('payload\n')
  })

  // #561: a child outlives the session that started it; an unmerged worktree child no longer pins its parent (#69)
  it('a session with an unmerged worktree child can be deleted, and the child stays with its worktree', async () => {
    const parent = await create(false)
    const worked = await wtMgr.starts.createSession({
      projectId: project.id, cwd: repo, tool: 'claude', permissionPreset: 'ask', worktree: true, worktreeBranch: 'feat/pin', askedBy: parent.id,
    })
    writeFileSync(join(worked.worktree!.path, 'w.txt'), 'x\n')
    await expect(wtMgr.archive.trash.trashSession(parent.id)).resolves.toBeUndefined()
    const left = wtMgr.table.listSessions().find((x) => x.id === worked.id)!
    expect(left.askedBy).toBe(parent.id)
    expect(existsSync(join(worked.worktree!.path, 'w.txt'))).toBe(true)
  })

  it('the default when deleting is to leave the worktree', async () => {
    const s = await create(true)
    const path = s.worktree!.path

    await wtRpc('agents.deleteSession', { sessionId: s.id })

    expect(existsSync(path)).toBe(true)
  })

  it('a manager given no worktree root makes its worktrees in the data folder, not the home folder (#2344)', async () => {
    const data = join(root, 'data')
    vi.stubEnv('CC_DATA_DIR', data)
    // A stand-in home folder: where the worktree would land without the data folder's root, never the person's
    const home = join(root, 'home')
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
    const mgr = new HostSessionManager(store, adapters, () => {})
    mgr.prLookup = async () => null
    const s = (await createRpcHandler(mgr, adapters)('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree: true })) as SessionInfo

    expect(s.worktree?.path).toBe(join(data, 'worktrees', project.id, s.id))
    expect(existsSync(home)).toBe(false)
  })

  it('a start removes the session folders a worktree removal left part way, and keeps every other (#2344)', async () => {
    const live = await create(true)
    const archived = await create(true)
    await wtRpc('agents.deleteSession', { sessionId: archived.id })
    const dir = join(wtRoot, project.id)
    // What git's own delete left on Windows: no `.git`, no longer listed, with paths past 260 characters
    const partWay = join(dir, randomUUID())
    let deep = join(partWay, 'node_modules')
    for (let i = 0; i < 12; i++) deep = join(deep, `.pnpm-store-package-${i}`)
    mkdirSync(deep, { recursive: true })
    writeFileSync(join(deep, 'index.js'), '')
    expect(join(deep, 'index.js').length).toBeGreaterThan(260)
    // No session owns it, and git still lists it: a purge without "remove worktree" kept it
    const listed = join(dir, randomUUID())
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'kept-at-purge', listed], { cwd: repo })
    // The same, with its `.git` gone and a file git ignores: still listed, so still kept
    const listedNoGit = join(dir, randomUUID())
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'kept-listed', listedNoGit], { cwd: repo })
    writeFileSync(join(listedNoGit, 'local.env'), 'what git ignores\n')
    rmSync(join(listedNoGit, '.git'))
    // Not a session's folder at all
    const other = join(dir, 'not-a-session')
    mkdirSync(other)
    // Part-way folders a session of another id still owns: its working folder is inside one, its worktree is the other
    const workedIn = join(dir, randomUUID())
    mkdirSync(join(workedIn, 'sub'), { recursive: true })
    const plain = await create(false)
    store.sessions.setSessionCwd(plain.id, join(workedIn, 'sub'))
    const movedInto = join(dir, randomUUID())
    mkdirSync(movedInto)
    const holder = await create(false)
    store.sessions.upsertSession({ ...holder, worktree: { path: movedInto, branch: 'held' } })
    // Unlisted, but with a `.git` of its own: not what a removal leaves
    const ownGit = join(dir, randomUUID())
    mkdirSync(ownGit)
    writeFileSync(join(ownGit, '.git'), 'gitdir: elsewhere\n')
    // A folder of a project this host does not know
    const unknownProject = join(wtRoot, randomUUID(), randomUUID())
    mkdirSync(unknownProject, { recursive: true })

    const restarted = new HostSessionManager(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), () => {}, undefined, { worktreeRoot: wtRoot })
    restarted.prLookup = async () => null
    await restarted.worktreeSweep

    expect(existsSync(partWay)).toBe(false)
    const kept = [live.worktree!.path, archived.worktree!.path, listed, listedNoGit, other, workedIn, movedInto, ownGit, unknownProject]
    expect(kept.filter((p) => !existsSync(p))).toEqual([])
  })

  /*
   * #204: the worktree the person chose to delete stays, in place and registered with git, until the session is
   * deleted for good — moving the folder would leave git's record pointing at nothing. Then it goes, uncommitted
   * changes and all, because the person heard about them in the dialog.
   */
  it('a worktree chosen for deletion stays registered while in the session archive and goes, changes and all, when purged', async () => {
    const s = await create(true)
    const path = s.worktree!.path
    writeFileSync(join(path, 'a.txt'), 'not committed yet\n')

    await wtRpc('agents.deleteSession', { sessionId: s.id, deleteWorktree: true })
    expect(readFileSync(join(path, 'a.txt'), 'utf8')).toBe('not committed yet\n')
    expect(execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repo, encoding: 'utf8' })).not.toMatch(/prunable/)
    const listed = (await wtRpc('trash.list', {})) as { sessions: TrashedSession[] }
    expect(listed.sessions.find((x) => x.id === s.id)?.worktree).toEqual({ path, branch: s.worktree!.branch, remove: true })

    await wtRpc('trash.purge', { sessionId: s.id })
    expect(existsSync(path)).toBe(false)
  })

  // #841 item 6: a removal that failed was swallowed, and the record went while the folder stayed
  it('a worktree that cannot be removed keeps its session archive entry, named in what failed, and goes on a later try', async () => {
    const s = await create(true)
    const path = s.worktree!.path
    await wtRpc('agents.deleteSession', { sessionId: s.id, deleteWorktree: true })
    // A locked worktree is refused by a single --force
    execFileSync('git', ['worktree', 'lock', path], { cwd: repo })

    const r = (await wtRpc('trash.empty', {})) as { purged: number; failed: { sessionId: string; error: string }[] }
    expect(r.purged).toBe(0)
    expect(r.failed).toEqual([{ sessionId: s.id, name: expect.any(String), error: expect.stringContaining(`Could not remove the worktree at ${path}`) }])
    expect(existsSync(path)).toBe(true)
    expect(store.trash.trashedSession(s.id)).not.toBeNull()
    await expect(wtRpc('trash.purge', { sessionId: s.id })).rejects.toThrow(/Could not remove the worktree at .*locked/)

    execFileSync('git', ['worktree', 'unlock', path], { cwd: repo })
    await wtRpc('trash.purge', { sessionId: s.id })
    expect(existsSync(path)).toBe(false)
    expect(store.trash.trashedSession(s.id)).toBeNull()
  })

  it('a worktree whose project folder moved says to delete it by hand, and goes once that is done', async () => {
    const s = await create(true)
    const path = s.worktree!.path
    await wtRpc('agents.deleteSession', { sessionId: s.id, deleteWorktree: true })
    const moved = `${repo}-moved`
    renameSync(repo, moved)
    try {
      const refused = wtRpc('trash.purge', { sessionId: s.id })
      await expect(refused).rejects.toThrow(`The project folder ${repo} is not there any more (moved or deleted), so git cannot remove its worktree at ${path}. It stays in the session archive: delete that folder yourself, then delete this entry again.`)
      rmSync(path, { recursive: true, force: true })
      await wtRpc('trash.purge', { sessionId: s.id })
      expect(store.trash.trashedSession(s.id)).toBeNull()
    } finally {
      renameSync(moved, repo)
    }
  })

  it('a worktree folder already gone does not hold the purge', async () => {
    const s = await create(true)
    await wtRpc('agents.deleteSession', { sessionId: s.id, deleteWorktree: true })
    rmSync(s.worktree!.path, { recursive: true, force: true })
    await wtRpc('trash.purge', { sessionId: s.id })
    expect(store.trash.trashedSession(s.id)).toBeNull()
  })

  it('asking for status gives what is needed to decide whether deleting is safe', async () => {
    const plain = await create(false)
    expect(await wtRpc('agents.worktreeStatus', { sessionId: plain.id })).toBeNull()

    const s = await create(true)
    expect(await wtRpc('agents.worktreeStatus', { sessionId: s.id })).toMatchObject({ dirty: false, changedFiles: 0 })

    writeFileSync(join(s.worktree!.path, 'a.txt'), 'fixed\n')
    expect(await wtRpc('agents.worktreeStatus', { sessionId: s.id })).toMatchObject({ dirty: true, changedFiles: 1 })
  })
})

/*
 * The worktree manager was folded into ordinary sessions (#561 part 3). A store a manager-era build wrote is read on its
 * terms: v48 gave each former manager's worktree children `askedBy` (store.test.ts), and from there the former manager
 * is an ordinary session that owns them as the agents it started.
 */
describe('after the worktree manager (#561 part 3)', () => {
  const boot = () =>
    new HostSessionManager(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), (e) => events.push(e))
  /** Ids as the tools name a session: by its id, never by a name */
  const OLD_MGR = '0ad00000-0000-4000-8000-000000000001'
  const WT_A = '0ad00000-0000-4000-8000-00000000000a'
  const OTHER = '0ad00000-0000-4000-8000-00000000000b'

  it('a worktree session with no parent stays as it is at startup: no manager is made to adopt it', async () => {
    const p = await addProject()
    store.sessions.upsertSession(wtRow('wt-a', p.id))
    store.sessions.upsertSession(wtRow('wt-b', p.id, { parentSessionId: 'gone-forever' }))
    store.messages.appendMessages([{ sessionId: 'wt-a', seq: 1, role: 'user', kind: 'text', payload: { text: 'should remain' }, ts: 1 }])

    const m2 = boot()

    const all = m2.table.listSessions()
    expect(all.map((s) => s.id).sort()).toEqual(['wt-a', 'wt-b'])
    expect(all.find((s) => s.id === 'wt-a')?.parentSessionId).toBeNull()
    expect(all.find((s) => s.id === 'wt-b')?.parentSessionId).toBe('gone-forever')
    expect(store.messages.loadMessages('wt-a', 10).length).toBe(1)
  })

  it('a former manager is an ordinary session that owns its worktree children, and can be deleted while they work', async () => {
    const p = await addProject()
    store.sessions.upsertSession(wtRow(OLD_MGR, p.id, { worktree: null, name: 'Worktree manager', autoNamed: false }))
    store.projects.setWorktreeManager(p.id, { sessionId: OLD_MGR, baseBranch: 'main' })
    // As v48 leaves them
    store.sessions.upsertSession(wtRow(WT_A, p.id, { parentSessionId: OLD_MGR, askedBy: OLD_MGR }))
    store.sessions.upsertSession(wtRow(OTHER, p.id, { worktree: null }))
    const m2 = boot()

    expect(m2.tools.roleOf(OLD_MGR)).toBe('session')
    // Its name stays what it was; nothing renames it now
    expect(m2.table.listSessions().find((s) => s.id === OLD_MGR)?.name).toBe('Worktree manager')
    // It acts on its child as on a session it started, by the path of work it gave (idle, so nothing to stop), and on nobody else's
    const stopped = await m2.assistantSlot.runCentraluTool(OLD_MGR, 'sessions', { action: 'stop', args: { sessionId: WT_A } })
    expect(stopped.text).toMatch(/ is already resting; nothing changed\.$/)
    const notMine = await m2.assistantSlot.runCentraluTool(OLD_MGR, 'sessions', { action: 'stop', args: { sessionId: OTHER } })
    expect(notMine).toMatchObject({ isError: true, text: expect.stringContaining(', not by you. You can stop only sessions you started.') })
    // The manager's own verbs are gone
    expect(await m2.assistantSlot.runCentraluTool(OLD_MGR, 'propose_worktree_session', { branch: 'feat/x' })).toMatchObject({ isError: true, text: expect.stringMatching(/^No tool "propose_worktree_session"/) })
    // The trunk its slot held is still the project's
    expect((await m2.projects.registry.listProjects()).find((x) => x.id === p.id)?.worktreeManager?.baseBranch).toBe('main')

    await expect(m2.archive.trash.trashSession(OLD_MGR)).resolves.toBeUndefined()
    expect(m2.table.listSessions().some((s) => s.id === WT_A)).toBe(true)
  })

  // Idle sleep (#568) keeps a session awake while work it waits on runs: a former manager's owned child is such work
  it('a former manager waits on its owned worktree child while that child works, and not once it rests', async () => {
    const p = await addProject()
    store.sessions.upsertSession(wtRow('old-mgr', p.id, { worktree: null }))
    store.sessions.upsertSession(wtRow('wt-a', p.id, { parentSessionId: 'old-mgr', askedBy: 'old-mgr' }))
    store.sessions.upsertSession(wtRow('stranger', p.id, { worktree: null }))
    const m2 = boot()
    expect(m2.processes.waitsOn('old-mgr')).toEqual([])
    await m2.inputs.send('wt-a', 'keep going')
    await new Promise((res) => setTimeout(res, 0))
    expect(m2.processes.waitsOn('old-mgr')).toEqual(['wt-a'])
    // Owning is askedBy, not being in the same project
    expect(m2.processes.waitsOn('stranger')).toEqual([])
    adapter.handleOf('wt-a')!.finishTurn()
    await new Promise((res) => setTimeout(res, 0))
    expect(m2.processes.waitsOn('old-mgr')).toEqual([])
  })

})
