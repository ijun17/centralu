import { afterAll, describe, expect, it } from 'vitest'
import { AcpAdapter } from '../adapters/acp/adapter.js'
import { FakeAcpPeer, INIT_RESULT } from '../adapters/acp/fake-peer.test-helpers.js'
import { temporaryFolder } from '../adapters/frames/replay.test-helpers.js'
import { grokProfile } from '../adapters/grok/index.js'
import { Store } from '../dev-services/store.js'
import { testHost } from '../test-host.js'
import { trustedProject } from './trusted-project.test-helpers.js'

class Adapter extends AcpAdapter {
  readonly tool = 'grok'
}

const folder = temporaryFolder('grok-background-')
afterAll(() => folder.remove())

const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r))
}

describe("the rows of Grok's background work when its process is gone", () => {
  for (const moment of ['at rest', 'in a turn', 'closed'] as const) {
    it(`are stopped, and the session can rest: ${moment}`, async () => {
      const peer = new FakeAcpPeer((method) => (method === 'initialize' ? { result: INIT_RESULT } : method === 'session/new' ? { result: { sessionId: 'ses' } } : method === 'session/prompt' && moment === 'in a turn' ? { hold: true } : { result: method === 'session/prompt' ? { stopReason: 'end_turn' } : {} }))
      const adapter = new Adapter({ ...grokProfile(), launch: async () => ({ command: 'fake', args: [] }), installedVersion: async () => '0' }, () => peer, 60_000)
      const host = testHost(new Store(), new Map([['grok', adapter]]), () => {})
      const project = await trustedProject(host, folder.path)
      const { id } = await host.starts.createSession({ projectId: project.id, cwd: project.path, tool: 'grok' })
      const rows = () => host.table.listSessions().find((s) => s.id === id)!.backgroundTasks.map((t) => `${t.description} ${t.status}`)
      await host.inputs.send(id, 'go')
      await settle()
      peer.write({ jsonrpc: '2.0', method: '_x.ai/session_notification', params: { sessionId: 'ses', update: { sessionUpdate: 'background_tasks', tasks: [{ task_id: 'c', kind: 'bash', status: 'running', command: 'npm run dev' }] } } })
      await settle()
      expect(rows()).toEqual(['npm run dev running'])
      if (moment === 'closed') await host.processes.closeProcess(id, () => {})
      else peer.exit(1)
      await settle()
      expect(rows()).toEqual(['npm run dev stopped'])
    })
  }
})
