/**
 * A bridge's credential stays well-formed after its session is purged (it is derived from the session id, #382), so what keeps
 * it from acting is the host's answer to each call: a session it no longer holds lists no tool and runs none (#1677)
 */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { tmpdir } from 'node:os'
import type { SessionInfo } from '@cc/protocol'
import { managerWorld } from './manager.test-helpers.js'

let w: ReturnType<typeof managerWorld>
let orc: SessionInfo

beforeEach(async () => {
  w = managerWorld()
  orc = await w.mgr.createSession({ projectId: null, cwd: tmpdir(), tool: 'claude', permissionPreset: 'auto', kind: 'orchestrator' })
})
afterEach(async () => {
  await w.mgr.tenure.disposeAll()
  w.store.close()
})

const bridgeCalls = (sessionId: string) => ({
  tools: () => w.rpc('assistant.tools', { sessionId }) as Promise<{ name: string }[]>,
  run: () => w.rpc('assistant.tool', { sessionId, name: 'list_sessions', args: {} }),
})

it('lists and runs the tools of a session the host holds', async () => {
  const bridge = bridgeCalls(orc.id)
  expect((await bridge.tools()).map((t) => t.name)).toContain('list_sessions')
  await expect(bridge.run()).resolves.toBeTruthy()
})

it('lists no tool and runs none for a session purged since its bridge started', async () => {
  const bridge = bridgeCalls(orc.id)
  await w.mgr.trash.trashSession(orc.id)
  await w.mgr.trash.purgeSession(orc.id)
  expect(await bridge.tools()).toEqual([])
  await expect(bridge.run()).rejects.toThrow('Only the Assistant can use this tool')
})
