import { describe, expect, it } from 'vitest'
import { MockPlatform } from './index.js'

describe('the mock project defaults', () => {
  it('a model chosen for a session leaves the project object add returned as it was', async () => {
    const m = new MockPlatform()
    const held = await m.projects.add('/tmp/defaults')
    await m.projects.setTrusted(held.id, true)
    const s = await m.agents.createSession({ projectId: held.id, cwd: held.path, tool: 'claude', permissionPreset: 'ask' })
    await m.agents.updateSettings(s.id, { model: 'opus', effort: 'high' })
    expect(held.defaultModels).toEqual({})
    expect((await m.projects.list()).find((p) => p.id === held.id)!.defaultModels.claude).toEqual({ model: 'opus', effort: 'high' })
  })
})
