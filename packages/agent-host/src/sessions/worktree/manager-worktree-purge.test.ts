/**
 * Worktree sessions: the trunk, copies, deletion and the purge, recovery snapshots, and a store from the worktree
 * manager era (the world: manager-worktree.test-helpers.ts).
 */
import { describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { SessionInfo, ToolName, TrashedSession } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { worktreeRecoveryDir } from './worktree-recovery.js'
import { testHost } from '../../test-host.js'
import { wtRow } from '../manager.test-helpers.js'
import { createRpcHandler, adapter, addProject, create, events, project, repo, root, store, useWorktreeRepo, useWorktreeWorld, wtMgr, wtRoot, wtRpc } from './manager-worktree.test-helpers.js'

useWorktreeWorld()

describe('worktree sessions: deletion and recovery', () => {
  useWorktreeRepo()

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
      const next = testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), (e) => events.push(e), undefined, { worktreeRoot: wtRoot })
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
      const next = testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), (e) => events.push(e), undefined, { worktreeRoot: wtRoot })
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
      const next = testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), (e) => events.push(e), undefined, { worktreeRoot: wtRoot })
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
    const mgr = testHost(store, adapters, () => {})
    mgr.merges.prLookup = async () => null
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

    const restarted = testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), () => {}, undefined, { worktreeRoot: wtRoot })
    restarted.merges.prLookup = async () => null
    await restarted.worktree.swept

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
    testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), (e) => events.push(e))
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
