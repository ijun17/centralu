import { describe, expect, it } from 'vitest'
import { MockPlatform } from './index.js'

describe('the mock project list', () => {
  it('names a project by the last segment of a native Windows path, as the host does on Windows', async () => {
    const m = new MockPlatform()
    expect((await m.projects.add({ path: String.raw`C:\Users\me\proj` })).name).toBe('proj')
    expect((await m.projects.add({ path: '/home/me/other' })).name).toBe('other')
  })

  it('refuses a worktree session in a project that is not trusted, since checking out runs the repository hooks', async () => {
    const m = new MockPlatform()
    const p = await m.projects.add({ path: '/tmp/untrusted-worktree' })
    await expect(
      m.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask', worktree: true }),
    ).rejects.toThrow('is not trusted, so checking out a worktree is refused')
  })
})
