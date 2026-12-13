import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inTurn } from '../idle.js'
import type { PermissionPreset } from '@cc/protocol'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'

describe('child sessions and the machine (#686)', () => {
  let w: CrossWorld
  beforeEach(async () => {
    w = await crossWorld()
  })
  afterEach(async () => {
    await w.dispose()
  })

  const claude = () => w.adapters.get('claude')!
  const handleOf = (id: string) => claude().handles.get(id)!
  const childrenOf = (id: string) => w.mgr.table.listSessions().filter((s) => s.askedBy === id)
  const session = async (preset: PermissionPreset = 'ask') =>
    (await w.mgr.starts.createSession({ projectId: w.caller.id, cwd: w.caller.path, tool: 'claude', permissionPreset: preset })).id

  describe('code intelligence', () => {

    it('keeps it for a child whose caller asks (lsp: true)', async () => {
      const s = await session()
      expect(await w.mgr.children.start(s, { task: 'rename the store API', lsp: true })).toMatchObject({ ok: true })
      const [child] = childrenOf(s)
      expect(handleOf(child!.id).opts.noCodeIntelligence).toBeUndefined()
    })

    it('an agent an app asked for starts without it', async () => {
      vi.spyOn(w.mgr.mail.view, 'appMail').mockReturnValue('m_task')
      const { sessionId } = await w.mgr.appsModule.sessions.startAppAgent({ app: { projectId: w.caller.id, appId: 'app-notes' }, appName: 'Notes', tool: 'claude', task: 'look around', callers: [] })
      expect(handleOf(sessionId).opts.noCodeIntelligence).toBe(true)
    })

    it("a started child starts without it and keeps that through a wake; the person's session keeps their setting", async () => {
      const s = await session()
      expect(handleOf(s).opts.noCodeIntelligence).toBeUndefined()
      const r = await w.mgr.children.start(s, { task: 'add a test' })
      if (!r.ok) throw new Error(r.error)
      expect(handleOf(r.sessionId).opts.noCodeIntelligence).toBe(true)

      handleOf(r.sessionId).externalId = 'ext-child'
      handleOf(r.sessionId).answer('done')
      await w.until(() => !inTurn(w.mgr.table.listSessions().find((x) => x.id === r.sessionId)!.state))
      const before = handleOf(r.sessionId)
      await w.mgr.processes.restartSession(r.sessionId)
      expect(handleOf(r.sessionId)).not.toBe(before)
      expect(handleOf(r.sessionId).opts.noCodeIntelligence).toBe(true)
    })
  })

  it('starts a child at once', async () => {
    const s = await session()
    expect(await w.mgr.children.start(s, { task: 'quick fix' })).toMatchObject({ ok: true, state: 'working' })
    expect(childrenOf(s)).toHaveLength(1)
  })
})
