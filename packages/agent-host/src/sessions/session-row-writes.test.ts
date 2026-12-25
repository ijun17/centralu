import { afterAll, afterEach, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { storedSession } from '../dev-services/stored-rows.test-helpers.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

const root = tempRoot('cc-session-row-writes-')
afterAll(() => removeTree(root))
afterEach(() => vi.restoreAllMocks())

it('writes the session row once per event that changes it, never for a streamed piece, and leaves it as a full write would', async () => {
  const w = managerWorld()
  const project = await trustedProject(w.rpc, root)
  const { id: sessionId } = await w.mgr.starts.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'ask' })
  const h = w.adapter.last!
  const writes = vi.spyOn(w.store.sessions, 'upsertSession')
  const written = async (step: () => unknown): Promise<number> => {
    writes.mockClear()
    await step()
    const count = writes.mock.calls.length
    const left = storedSession(w.store, sessionId)
    w.store.sessions.upsertSession(w.mgr.table.sessionOf(sessionId))
    expect(left).toEqual(storedSession(w.store, sessionId))
    return count
  }
  const pieces = () => {
    for (let i = 0; i < 100; i++) h.emitDelta('piece ')
  }
  const events: NormalizedEvent[] = [
    { type: 'state_change', sessionId, state: 'working' },
    { type: 'message_delta', sessionId, role: 'assistant', text: 'a first piece opens a message' },
    { type: 'context_update', sessionId, used: 1000, window: 200_000, exactness: 'exact' },
    { type: 'notice', sessionId, level: 'info', text: 'a stored message' },
  ]
  for (const e of events) expect([e.type, await written(() => h.emitEvent(e))]).toEqual([e.type, 1])
  h.emitDelta('a new message')
  expect(await written(pieces)).toBe(0)

  h.externalId = 'moved'
  expect(await written(pieces)).toBe(1)
  expect(await written(() => h.finishTurn())).toBe(1)

  await written(() => w.mgr.events.deliver(sessionId, 'go on'))
  expect(await written(pieces)).toBe(0)
})
