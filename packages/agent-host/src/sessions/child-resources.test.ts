import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inTurn } from '../idle.js'
import type { PermissionPreset } from '@cc/protocol'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'

/**
 * What a child session costs the machine (#686): a child starts without code intelligence (its CLI's language servers) unless its
 * caller asks for it, and keeps that through every wake; sessions the person starts keep the person's own setting. A start goes at
 * once, with no memory gate (owner 12-05 Q4).
 */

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
  const childrenOf = (id: string) => w.mgr.listSessions().filter((s) => s.askedBy === id)
  const session = async (preset: PermissionPreset = 'normal') =>
    (await w.mgr.createSession({ projectId: w.caller.id, cwd: w.caller.path, tool: 'claude', permissionPreset: preset })).id
  const allowProject = () => w.store.permissions.setProjectConsent(w.caller.id, w.caller.id, 'agents')

  describe('code intelligence', () => {

    it('keeps it for a child whose caller asks (lsp: true)', async () => {
      allowProject()
      const s = await session()
      expect(await w.mgr.startAgent(s, { task: 'rename the store API', lsp: true })).toMatchObject({ ok: true })
      const [child] = childrenOf(s)
      expect(handleOf(child!.id).opts.noCodeIntelligence).toBeUndefined()
    })

    it('an agent an app asked for starts without it', async () => {
      const id = await new Promise<string>((resolve, reject) => {
        w.mgr
          .appSessions.runAppAgent(
            { app: { projectId: w.caller.id, appId: 'app-notes' }, appName: 'Notes', tool: 'claude', prompt: 'look around', callers: [] },
            { signal: new AbortController().signal, progress: () => {}, onSession: resolve },
          )
          .catch(reject)
      })
      expect(handleOf(id).opts.noCodeIntelligence).toBe(true)
    })

    it("a started child starts without it and keeps that through a wake; the person's session keeps their setting", async () => {
      allowProject()
      const s = await session()
      expect(handleOf(s).opts.noCodeIntelligence).toBeUndefined()
      const r = await w.mgr.startAgent(s, { task: 'add a test' })
      if (!r.ok) throw new Error(r.error)
      expect(handleOf(r.sessionId).opts.noCodeIntelligence).toBe(true)

      // A new process (a restart, a wake, a host's resume) starts as the first one did
      handleOf(r.sessionId).externalId = 'ext-child'
      handleOf(r.sessionId).answer('done')
      await w.until(() => !inTurn(w.mgr.listSessions().find((x) => x.id === r.sessionId)!.state))
      const before = handleOf(r.sessionId)
      await w.mgr.processes.restartSession(r.sessionId)
      expect(handleOf(r.sessionId)).not.toBe(before)
      expect(handleOf(r.sessionId).opts.noCodeIntelligence).toBe(true)
    })
  })

  // No memory gate (owner 12-05 Q4): a start goes at once
  it('starts a child at once', async () => {
    allowProject()
    const s = await session()
    expect(await w.mgr.startAgent(s, { task: 'quick fix' })).toMatchObject({ ok: true, state: 'working' })
    expect(childrenOf(s)).toHaveLength(1)
  })
})
