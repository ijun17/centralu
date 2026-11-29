import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AdapterCapabilities } from '@cc/protocol'
import { AcpAdapter } from '../acp/adapter.js'
import { FakeAcpPeer, INIT_RESULT, type PeerScript } from '../acp/fake-peer.test-helpers.js'
import { frameRecorder, lookupRecording } from './recorder.js'

let dir: string
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('the frame recorder', () => {
  it('writes a later host’s process to a file of its own, not after an earlier host’s (#1562 review)', () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-frames-'))
    // What the host before this one wrote for the same session: its count started at 1 too
    writeFileSync(join(dir, 's-restarted.1.jsonl'), '{"t":0,"dir":"out","line":"earlier"}\n')
    frameRecorder('s-restarted', { CC_RECORD_FRAMES: dir })!.frame('out', 'later')
    expect(readdirSync(dir).sort()).toEqual(['s-restarted.1.jsonl', 's-restarted.2.jsonl'])
    expect(readFileSync(join(dir, 's-restarted.1.jsonl'), 'utf8')).not.toContain('later')
  })

  it('records a lookup under the session a recording run names, and only while it records', () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-frames-'))
    expect(lookupRecording({ CC_RECORD_FRAMES: dir, CC_RECORD_LOOKUPS_AS: 'record-history' })).toBe('record-history')
    expect(lookupRecording({ CC_RECORD_LOOKUPS_AS: 'record-history' })).toBeUndefined()
    expect(lookupRecording({ CC_RECORD_FRAMES: dir })).toBeUndefined()
  })

  it("records an ACP lookup's process among the processes of the session a recording run names, and not otherwise", async () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-frames-'))
    const script: PeerScript = (method) => ({ result: method === 'initialize' ? { ...INIT_RESULT, agentCapabilities: { sessionCapabilities: { list: {} } } } : { sessions: [] } })
    const adapter = new Lookups(
      {
        descriptor: { name: 'fake', label: 'Fake', mark: 'F', install: 'install it', login: 'log in' },
        capabilities: {} as AdapterCapabilities,
        surface: undefined as never,
        launch: async () => ({ command: 'fake', args: [] }),
        detect: async () => ({ tool: 'fake', installed: true, loggedIn: true, detail: '' }),
        installedVersion: async () => null,
      },
      () => new FakeAcpPeer(script),
    )
    vi.stubEnv('CC_RECORD_FRAMES', dir)
    try {
      await adapter.listExternalSessions('/work', 5)
      expect(readdirSync(dir)).toEqual([])
      vi.stubEnv('CC_RECORD_LOOKUPS_AS', 'record-history')
      await adapter.listExternalSessions('/work', 5)
      expect(readdirSync(dir)).toEqual(['record-history.1.jsonl'])
      expect(readFileSync(join(dir, 'record-history.1.jsonl'), 'utf8')).toContain('session/list')
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

class Lookups extends AcpAdapter {
  readonly tool = 'fake'
}
