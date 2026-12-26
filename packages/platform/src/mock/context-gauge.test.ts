import { describe, expect, it } from 'vitest'
import { createMockPlatform } from './index.js'
import { trustedProject } from './trusted-project.test-helpers.js'

describe('the mock context gauge', () => {
  it('follows a reading and a fresh conversation, and stays at a compaction until the next reading', async () => {
    const mock = createMockPlatform()
    try {
      const p = await trustedProject(mock.projects, '/tmp/context-gauge')
      const s = await mock.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
      const context = async () => (await mock.sessions.list()).find((x) => x.id === s.id)!.context

      mock.emit({ type: 'compaction', sessionId: s.id, failed: false, before: 964_000, after: 8_800 })
      expect(await context()).toBeNull()

      mock.emit({ type: 'context_update', sessionId: s.id, used: 964_000, window: 1_000_000, exactness: 'exact' })
      mock.emit({ type: 'compaction', sessionId: s.id, failed: true, reason: 'Not enough messages to compact.' })
      expect(await context()).toEqual({ used: 964_000, window: 1_000_000, exactness: 'exact' })

      mock.emit({ type: 'compaction', sessionId: s.id, failed: false, before: 964_000, after: 8_800 })
      expect(await context()).toEqual({ used: 964_000, window: 1_000_000, exactness: 'exact' })

      mock.emit({ type: 'conversation_reset', sessionId: s.id, trigger: 'clear' })
      expect(await context()).toBeNull()
    } finally {
      await mock.dispose()
    }
  })
})
