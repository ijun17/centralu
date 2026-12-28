import { describe, expect, it } from 'vitest'
import { createMockPlatform } from './index.js'
import { trustedProject } from './trusted-project.test-helpers.js'

describe('mock registry defaults', () => {
  it('a project with no choice of its own says the agent picked last in any project, and none before the first pick', async () => {
    const mock = createMockPlatform()
    try {
      mock.lastPicked = null
      const [a, b] = [await trustedProject(mock.projects, '/tmp/first'), await trustedProject(mock.projects, '/tmp/second')]
      const says = async () => (await mock.projects.list()).map((p) => p.defaultTool)
      expect(await says()).toEqual([null, null])
      await expect(mock.assistant.get()).rejects.toThrow('No agent is picked yet')
      await mock.agents.createSession({ projectId: b.id, cwd: b.path, tool: 'codex' })
      expect(await says()).toEqual(['codex', 'codex'])
      await mock.agents.createSession({ projectId: a.id, cwd: a.path, tool: 'claude' })
      expect(await says()).toEqual(['claude', 'codex'])
      expect((await mock.assistant.get()).tool).toBe('claude')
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
      const start = (tool: typeof other) => mock.agents.createSession({ projectId: p.id, cwd: p.path, tool })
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
