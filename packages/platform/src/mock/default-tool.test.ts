import { describe, expect, it } from 'vitest'
import { createMockPlatform } from './index.js'
import { trustedProject } from './trusted-project.test-helpers.js'

describe('mock registry defaults', () => {
  it('defaults projects and the Assistant to the first registered tool even when a later CLI is installed', async () => {
    const mock = createMockPlatform()
    try {
      mock.detected[0] = { ...mock.detected[0]!, installed: false, loggedIn: false }
      expect(mock.detected[1]!.installed).toBe(true)
      expect((await mock.projects.add({ path: '/tmp/registry-default' })).defaultTool).toBe(mock.detected[0].name)
      expect((await mock.assistant.get()).tool).toBe(mock.detected[0].name)
    } finally {
      await mock.dispose()
    }
  })

  it("a session on another tool moves the project's default and tells every window, as the host does", async () => {
    const mock = createMockPlatform()
    try {
      const p = await trustedProject(mock.projects, '/tmp/default-moves')
      const events: string[] = []
      mock.events.subscribe((e) => events.push(e.type))
      const other = mock.detected.find((t) => t.name !== p.defaultTool)!.name
      const start = (tool: typeof other) => mock.agents.createSession({ projectId: p.id, cwd: p.path, tool, permissionPreset: 'ask' })
      await start(other)
      expect((await mock.projects.list()).find((x) => x.id === p.id)!.defaultTool).toBe(other)
      expect(events.filter((t) => t === 'projects_changed')).toHaveLength(1)
      await start(other)
      expect(events.filter((t) => t === 'projects_changed')).toHaveLength(1)
    } finally {
      await mock.dispose()
    }
  })
})
