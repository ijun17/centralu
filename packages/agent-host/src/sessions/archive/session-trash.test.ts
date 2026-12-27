import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionInfo } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { branchWasThereKey, codeIntelligenceKey } from '../session-facts.js'
import type { Store } from '../../dev-services/store.js'
import { SessionTrash, type SessionTrashHost, type SessionTrashOwn } from './session-trash.js'
import { SessionTable } from '../session-core.js'
import { modulesOver, noModules, noSiblings } from '../other-modules.test-helpers.js'

type Private = {
  trashSessionOnce(...a: unknown[]): Promise<void>
  trashOp<T>(id: string, run: () => Promise<T>): Promise<T>
}
const privates = (t: SessionTrash) => t as unknown as Private

function trashWith(host: Partial<SessionTrashHost>, own: () => SessionTrashOwn = noSiblings, modules = noModules): SessionTrash {
  return new SessionTrash({ meta: new Map(), ...host } as SessionTrashHost, own, modules)
}

const cleaning = (worktreeCleanup = new Map<string, string>()) => (() => ({ worktree: { worktrees: { worktreeCleanup } } })) as unknown as () => SessionTrashOwn

describe('deleting', () => {
  it('two deletes at once share one deletion', async () => {
    const trash = trashWith({})
    let runs = 0
    let finish!: () => void
    privates(trash).trashSessionOnce = () => {
      runs++
      return new Promise<void>((r) => (finish = r))
    }
    const a = trash.trashSession('s')
    const b = trash.trashSession('s')
    finish()
    await Promise.all([a, b])
    expect(runs).toBe(1)
    expect(trash.trashing.has('s')).toBe(false)
  })
})

describe('one trash operation at a time', () => {
  it('refuses a second operation on the session, and one during its worktree cleanup', async () => {
    const worktreeCleanup = new Map<string, string>()
    const trash = trashWith({}, cleaning(worktreeCleanup))
    let release!: () => void
    const first = privates(trash).trashOp('s', () => new Promise<void>((r) => (release = r)))
    await expect(privates(trash).trashOp('s', async () => {})).rejects.toThrow('That session is already being deleted')
    release()
    await first
    await expect(privates(trash).trashOp('s', async () => 'ok')).resolves.toBe('ok')
    worktreeCleanup.set('s', '/w')
    await expect(privates(trash).trashOp('s', async () => {})).rejects.toThrow('That session is already being deleted')
  })
})

describe('the session archive itself', () => {
  it('emptying goes on past a failure and says which', async () => {
    const store = { trash: { trashedNames: () => [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }] }, subagentSteps: { listTrashed: () => [] } } as unknown as Store
    const trash = trashWith({ store })
    trash.purge.purgeSession = async (id: string) => {
      if (id === 'b') throw new Error('the folder is in use')
    }
    expect(await trash.emptyTrash()).toEqual({ purged: 2, failed: [{ sessionId: 'b', name: 'B', error: 'the folder is in use' }] })
  })

  it('reading a session that is not in the session archive says so', async () => {
    const trash = trashWith({ store: { trash: { isTrashed: () => false } } as unknown as Store })
    await expect(trash.readTrashed('s', 10)).rejects.toThrow('Not in the session archive: s')
  })
})

describe('a purge while the delete still runs (#839)', () => {
  it('waits for the delete: the session is in the session archive, and its last steps are still to come', async () => {
    const trash = trashWith({}, cleaning())
    let finish!: () => void
    privates(trash).trashSessionOnce = () => new Promise<void>((r) => (finish = r))
    const deleting = trash.trashSession('s')
    const steps: string[] = []
    const purging = privates(trash).trashOp('s', async () => (steps.push('purge'), 'purged'))
    await Promise.resolve()
    expect(steps).toEqual([])
    finish()
    await deleting
    await expect(purging).resolves.toBe('purged')
    expect(steps).toEqual(['purge'])
  })
})

describe('a delete while a purge still runs (#839 review)', () => {
  it('is refused: one trash operation at a time', async () => {
    const trash = trashWith({}, cleaning())
    let runs = 0
    privates(trash).trashSessionOnce = async () => {
      runs++
    }
    let finish!: () => void
    const purging = privates(trash).trashOp('s', () => new Promise<void>((r) => (finish = r)))
    await expect(trash.trashSession('s')).rejects.toThrow('That session is already being deleted')
    expect(runs).toBe(0)
    finish()
    await purging
    await trash.trashSession('s')
    expect(runs).toBe(1)
  })
})

describe('purging a session for good', () => {
  let data = ''
  beforeEach(() => {
    data = mkdtempSync(join(tmpdir(), 'cc-purge-'))
    vi.stubEnv('CC_DATA_DIR', data)
  })
  afterEach(() => {
    rmSync(data, { recursive: true, force: true })
  })

  type Opts = { removeExternal?: boolean; externalId?: string | null; held?: boolean; starting?: boolean; worktree?: boolean; adapter?: boolean | 'gone' }
  function setup(id: string, o: Opts = {}) {
    const calls: string[] = []
    const deleteExternalConversation = vi.fn(async () => {})
    const session = {
      id, tool: 'claude', externalId: o.externalId === undefined ? 'ext-1' : o.externalId, importedFrom: null,
      worktree: o.worktree ? { path: join(data, 'gone-worktree'), branch: 'b' } : null,
    } as unknown as SessionInfo
    const table = new SessionTable()
    const other = { id: 'other', tool: 'claude', externalId: 'ext-1', importedFrom: null } as SessionInfo
    if (o.held) table.putSession(other)
    if (o.starting) table.starting.set(other.id, { projectId: null, cwd: data, row: other, early: [] })
    const record = { projectId: null, projectPath: o.worktree ? join(data, 'gone-repo') : null, removeExternal: o.removeExternal ?? false, removeWorktree: o.worktree ?? false }
    const host = {
      meta: table.meta,
      starting: table.starting,
      onConversation: table.onConversation,
      adapters: new Map<string, AgentAdapter>(o.adapter === 'gone' ? [] : [['claude', (o.adapter === false ? {} : { deleteExternalConversation }) as unknown as AgentAdapter]]),
      store: {
        trash: { trashedSession: () => ({ session, record }), purgeSession: async () => void calls.push('rows') },
        sessions: { sessionCwd: () => join(data, 'cwd') },
        settings: { deleteAppSetting: (k: string) => calls.push(`setting:${k}`) },
      },
    }
    const own = {
      worktree: {
        repaired: Promise.resolve(),
        root: join(data, 'worktrees'),
        worktrees: { worktreeCleanup: new Map() },
        stageWorktreeRecoveryRemoval: async () => ({ commit: async () => {}, abort: async () => {} }),
      },
      handoffs: { handoffNotes: { sweepOrphanHandoffNotes: async () => {} } },
    }
    const usage = { recorder: { forget: () => {} }, ledger: { forget: () => {} } }
    return { trash: trashWith(host as unknown as Partial<SessionTrashHost>, () => own as unknown as SessionTrashOwn, modulesOver({ usage })), calls, deleteExternalConversation }
  }

  it('lets go of its attachments and its settings keys, and asks nothing of the tool by default', async () => {
    const id = randomUUID()
    const dir = join(data, 'attachments', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'a.png'), 'x')
    const { trash, calls, deleteExternalConversation } = setup(id)
    await trash.purgeSession(id)
    expect(existsSync(dir)).toBe(false)
    expect(calls).toEqual(['rows', `setting:${codeIntelligenceKey(id)}`, `setting:${branchWasThereKey(id)}`])
    expect(deleteExternalConversation).not.toHaveBeenCalled()
  })

  it('removes the tool conversation file when chosen, in the folder it ran in', async () => {
    const id = randomUUID()
    const { trash, deleteExternalConversation } = setup(id, { removeExternal: true })
    await trash.purgeSession(id)
    expect(deleteExternalConversation).toHaveBeenCalledWith('ext-1', join(data, 'cwd'))
  })

  it('has no file to remove when the session has no external id, however it was chosen', async () => {
    const id = randomUUID()
    const { trash, deleteExternalConversation } = setup(id, { removeExternal: true, externalId: null })
    await trash.purgeSession(id)
    expect(deleteExternalConversation).not.toHaveBeenCalled()
  })

  it.each(['held', 'starting'])('leaves the file alone while a session that is %s has the same conversation', async (by) => {
    const id = randomUUID()
    const { trash, deleteExternalConversation, calls } = setup(id, { removeExternal: true, [by]: true })
    await trash.purgeSession(id)
    expect(deleteExternalConversation).not.toHaveBeenCalled()
    expect(calls).toContain('rows')
  })

  it('goes, its file left where the tool keeps it, when the tool has no delete for it (decision 43)', async () => {
    const id = randomUUID()
    const { trash, calls } = setup(id, { removeExternal: true, adapter: false })
    await expect(trash.purgeSession(id)).resolves.toBeUndefined()
    expect(calls).toContain('rows')
  })

  it('goes, its file left where that tool keeps it, when this build no longer runs the tool (archived with the file to go before)', async () => {
    const id = randomUUID()
    const { trash, calls, deleteExternalConversation } = setup(id, { removeExternal: true, adapter: 'gone' })
    await expect(trash.purgeSession(id)).resolves.toBeUndefined()
    expect(calls).toContain('rows')
    expect(deleteExternalConversation).not.toHaveBeenCalled()
  })

  it('is not an error when the worktree it was to remove is already gone', async () => {
    const id = randomUUID()
    const { trash, calls } = setup(id, { worktree: true })
    await expect(trash.purgeSession(id)).resolves.toBeUndefined()
    expect(calls).toContain('rows')
  })
})
