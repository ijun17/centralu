/**
 * A bridge's credential stays well-formed after its session is purged (it is derived from the session id, #382), so what keeps
 * it from acting is the host's answer to each call: a session it no longer holds lists no tool and runs none (#1677). One
 * still starting, its row not yet stored, lists its role's tools
 */
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { SessionInfo } from '@cc/protocol'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { managerWorld } from './manager.test-helpers.js'

let w: ReturnType<typeof managerWorld>
let orc: SessionInfo
let cwd: string

beforeEach(async () => {
  w = managerWorld()
  cwd = tempRoot('cc-bridge-gone-')
  orc = await w.mgr.starts.createSession({ projectId: null, cwd, tool: 'claude', permissionPreset: 'auto', kind: 'orchestrator' })
})
afterEach(async () => {
  await w.mgr.tenure.disposeAll()
  w.store.close()
  await removeTree(cwd)
})

const bridgeCalls = (sessionId: string) => ({
  tools: () => w.rpc('assistant.tools', { sessionId }) as Promise<{ name: string }[]>,
  run: () => w.rpc('assistant.tool', { sessionId, name: 'sessions', args: { action: 'find' } }),
})

it('lists and runs the tools of a session the host holds', async () => {
  const bridge = bridgeCalls(orc.id)
  expect((await bridge.tools()).map((t) => t.name)).toContain('sessions')
  const ran = await bridge.run()
  expect(ran).toMatchObject({ text: expect.any(String) })
  expect(ran).not.toHaveProperty('isError', true)
})

it('lists no tool and runs none for a session purged since its bridge started', async () => {
  const bridge = bridgeCalls(orc.id)
  await w.mgr.archive.trash.trashSession(orc.id)
  await w.mgr.archive.purgeSession(orc.id)
  expect(await bridge.tools()).toEqual([])
  await expect(bridge.run()).rejects.toThrow('This session is not here')
})

it("lists its role's tools to a bridge that asks while the session starts, before its row is stored (an ACP session/new)", async () => {
  const asked: string[][] = []
  const create = w.adapter.createSession.bind(w.adapter)
  w.adapter.createSession = async (opts, emit) => {
    asked.push(((await w.rpc('assistant.tools', { sessionId: opts.sessionId })) as { name: string }[]).map((t) => t.name))
    return create(opts, emit)
  }
  await w.mgr.starts.createSession({ projectId: null, cwd, tool: 'claude', permissionPreset: 'auto', kind: 'orchestrator' })
  await w.mgr.starts.createSession({ projectId: null, cwd, tool: 'claude', permissionPreset: 'auto' })
  // The Assistant's tools, then an ordinary session's: each its role's, none empty
  expect(asked).toHaveLength(2)
  expect(asked[0]).toEqual(expect.arrayContaining(['sessions', 'mail', 'centralu']))
  expect(asked[1]).toEqual(expect.arrayContaining(['sessions', 'mail']))
  expect(asked[1]).not.toContain('centralu')
})
