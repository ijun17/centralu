import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'

describe('a session deleted while a switch waits (#839)', () => {
  let w: CrossWorld
  beforeEach(async () => {
    w = await crossWorld()
  })
  afterEach(async () => {
    await w.dispose()
  })

  const session = async () => {
    const id = (await w.mgr.starts.createSession({ projectId: w.caller.id, cwd: w.caller.path, tool: 'claude', permissionPreset: 'ask' })).id
    w.adapters.get('claude')!.handles.get(id)!.externalId = 'ext-1'
    w.adapters.get('claude')!.handles.get(id)!.event({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'Ready.' })
    return id
  }
  const held = () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    return { gate, release }
  }

  it('a tool switch is refused, and the archived row keeps its tool', async () => {
    const id = await session()
    const codex = w.adapters.get('codex')!
    const { gate, release } = held()
    const detect = codex.detect.bind(codex)
    let checking = false
    codex.detect = async () => {
      checking = true
      await gate
      return detect()
    }
    const switching = w.mgr.processes.switchTool(id, 'codex')
    void switching.catch(() => {})
    await w.until(() => checking)
    await w.mgr.archive.trash.trashSession(id)
    const events = w.events.length
    release()
    await expect(switching).rejects.toMatchObject({ code: 'session_not_found' })
    expect(w.store.trash.trashedSession(id)?.session.tool).toBe('claude')
    expect(w.events.slice(events).filter((e) => e.sessionId === id)).toEqual([])
  })
})
