import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'

describe('what is kept of the turns a hub follows', () => {
  let w: CrossWorld
  beforeEach(async () => {
    w = await crossWorld()
  })
  afterEach(() => w.dispose())
  const handleOf = (id: string) => w.adapters.get('claude')!.handles.get(id)!
  async function withNote() {
    const id = await w.callerSession()
    await w.mgr.inputs.send(id, 'the task')
    await w.mgr.inputs.send(id, 'a note')
    return id
  }

  it('writes nothing of what an earlier build kept of whose a turn is, through turns, a stop, a crash and a new process', async () => {
    const id = await withNote()
    const kept = () => ['turn_inputs', 'report_turn', 'input_origins'].map((name) => w.store.settings.appSetting(`${name}:${id}`)).filter((v) => v !== null)
    handleOf(id).turnInputs = () => []
    handleOf(id).answer('done')
    handleOf(id).turnStartInputs = () => [handleOf(id).ids.at(-1)!]
    handleOf(id).event({ type: 'state_change', sessionId: id, state: 'working' })
    await w.mgr.inputs.send(id, 'typed by the person')
    w.mgr.inputs.interrupt(id)
    await w.mgr.inputs.send(id, 'again')
    handleOf(id).externalId = 'conversation-1'
    handleOf(id).event({ type: 'error', sessionId: id, error: { code: 'adapter_crashed', message: 'gone', retryable: false } })
    await w.mgr.inputs.send(id, 'after the crash')
    expect(kept()).toEqual([])
    handleOf(id).answer('done')
    expect(kept()).toEqual([])
  })
})
