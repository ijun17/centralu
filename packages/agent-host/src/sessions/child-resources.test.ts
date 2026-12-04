import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PermissionPreset } from '@cc/protocol'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'
import { MemoryGate } from './memory-gate.js'
import { runTool } from '../tools/runner.js'
import { PARENT, contextFor, world } from '../tools/tools.test-helpers.js'
import { addressOf, wireHostMail } from './host-mail.test-helpers.js'

/**
 * What a child session costs the machine (#686, owner decision 2026-10-15):
 *   - a child starts without code intelligence (its CLI's language servers) unless its caller asks for it, and keeps
 *     that through every wake; sessions the person starts keep the person's own setting;
 *   - a new child is started only while the machine has memory for it: below the floor, a start queues
 *     and answers with a handle, a fork becomes a place in the busy session's queue, and an app's agent waits inside
 *     the app's call.
 */

const GB = 1024 ** 3

describe('child sessions and the machine (#686)', () => {
  let w: CrossWorld
  let free: number
  beforeEach(async () => {
    w = await crossWorld()
    free = 8 * GB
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
  const gate = (maxWaitMs = 10_000) => {
    const g = new MemoryGate({ read: async () => free, recheckMs: 20, maxWaitMs })
    w.mgr.useMemoryGate(g)
    return g
  }
  const said = (id: string, what: string) => w.store.messages.loadMessages(id, 50).some((m) => JSON.stringify(m.payload).includes(what))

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
  })

  describe('memory', () => {

    it('starts at once while memory is above the floor', async () => {
      gate()
      allowProject()
      const s = await session()
      free = 2.5 * GB
      expect(await w.mgr.startAgent(s, { task: 'quick fix' })).toMatchObject({ ok: true, state: 'working' })
      expect(childrenOf(s)).toHaveLength(1)
    })

    it('gives up after the bound, and the caller and the person are told', async () => {
      gate(150)
      allowProject()
      wireHostMail(w.mgr, w.store)
      const s = await session()
      free = 0.5 * GB
      await w.mgr.startAgent(s, { task: 'long job' })
      // A notice in the caller's mail (design §12)
      const notice = () => w.store.mailbox.feedOf(addressOf(s), { limit: 20 }).find((m) => m.sender === 'centralu' && m.body.includes('was not started:'))?.body
      await w.until(() => !!notice(), 3000)
      expect(notice()).toContain('Memory stayed below 2.0 GB')
      expect(said(s, 'memory stayed below 2.0 GB')).toBe(true)
      expect(childrenOf(s)).toEqual([])
      expect(w.store.children.listAgentStartRequests()).toEqual([])
    })

    it("an app's agent waits inside the app's call, says so as progress, and starts when memory recovers", async () => {
      gate()
      free = 1 * GB
      const progress: string[] = []
      let sessionId: string | undefined
      void w.mgr
        .appSessions.runAppAgent(
          { app: { projectId: w.caller.id, appId: 'app-notes' }, appName: 'Notes', tool: 'claude', prompt: 'look around', callers: [] },
          { signal: new AbortController().signal, progress: (m) => progress.push(m), onSession: (id) => (sessionId = id) },
        )
        .catch(() => {})
      await w.until(() => progress.length > 0)
      expect(progress[0]).toContain('waiting for memory: 1.0 GB free, 2.0 GB needed')
      await new Promise((r) => setTimeout(r, 100))
      expect(sessionId).toBeUndefined()
      free = 4 * GB
      await w.until(() => !!sessionId)
    })

    it("an app's agent waiting for memory ends without a session when the app's call is cancelled", async () => {
      gate()
      free = 1 * GB
      const ctl = new AbortController()
      let sessionId: string | undefined
      const run = w.mgr.appSessions.runAppAgent(
        { app: { projectId: w.caller.id, appId: 'app-notes' }, appName: 'Notes', tool: 'claude', prompt: 'look around', callers: [] },
        { signal: ctl.signal, progress: () => {}, onSession: (id) => (sessionId = id) },
      )
      await new Promise((r) => setTimeout(r, 50))
      ctl.abort()
      await expect(run).rejects.toThrow('waiting for memory')
      free = 4 * GB
      await new Promise((r) => setTimeout(r, 100))
      expect(sessionId).toBeUndefined()
    })
  })
})
