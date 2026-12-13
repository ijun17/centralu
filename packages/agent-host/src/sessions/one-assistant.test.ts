import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'
import { testHost } from '../test-host.js'

describe('the Assistant asked for twice at once (#839)', () => {
  let w: CrossWorld
  beforeEach(async () => {
    w = await crossWorld()
  })
  afterEach(async () => {
    await w.dispose()
  })

  it('is created once, and both callers get it', async () => {
    const [a, b] = await Promise.all([w.mgr.assistantSlot.assistant(), w.mgr.assistantSlot.assistant()])
    expect(a.id).toBe(b.id)
    expect(w.mgr.table.listSessions().filter((s) => s.kind === 'assistant')).toHaveLength(1)
    expect(w.adapters.get('claude')!.handles.size).toBe(1)
    expect((await w.mgr.assistantSlot.assistant()).id).toBe(a.id)
  })
})

describe('the role session an earlier build named (#2133)', () => {
  let w: CrossWorld
  beforeEach(async () => {
    w = await crossWorld()
  })
  afterEach(async () => {
    await w.dispose()
  })

  const restarted = async () => {
    const next = testHost(w.store, w.adapters, () => {})
    const name = next.table.listSessions().find((s) => s.kind === 'assistant')?.name
    await next.tenure.disposeAll()
    return name
  }

  it('is named Assistant at the next start', async () => {
    const role = await w.mgr.assistantSlot.assistant()
    w.mgr.sessionSettings.rename(role.id, 'Orchestrator')
    expect(await restarted()).toBe('Assistant')
  })

  it('keeps a name the person gave it', async () => {
    const role = await w.mgr.assistantSlot.assistant()
    w.mgr.sessionSettings.rename(role.id, 'Helper')
    expect(await restarted()).toBe('Helper')
  })
})
