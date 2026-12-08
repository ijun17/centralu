import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'

/** What this host keeps, and how it reads the hub's sender, of the turns a hub follows */
describe('what is kept of the turns a hub follows', () => {
  let w: CrossWorld
  const FROM = { sessionId: '_hub-orchestrator', name: 'Parent' }
  beforeEach(async () => {
    w = await crossWorld()
  })
  afterEach(() => w.dispose())
  const handleOf = (id: string) => w.adapters.get('claude')!.handles.get(id)!
  /** A hub's task, then a note into the running turn: the note is given after the turn began */
  async function withNote() {
    const id = await w.callerSession()
    await w.mgr.inputs.send(id, 'the task', undefined, FROM)
    await w.mgr.inputs.send(id, 'a note', undefined, FROM)
    return id
  }

  // docs/plans/turn-starter.md "After #1948 step 3": an earlier build reads these after a rollback, so this build never leaves a value there
  it('writes nothing of what an earlier build kept of whose a turn is, through turns, a stop, a crash and a new process', async () => {
    const id = await withNote()
    const kept = () => ['turn_inputs', 'report_turn', 'input_origins'].map((name) => w.store.settings.appSetting(`${name}:${id}`)).filter((v) => v !== null)
    handleOf(id).turnInputs = () => []
    handleOf(id).answer('done')
    handleOf(id).turnStartInputs = () => [handleOf(id).ids.at(-1)!]
    handleOf(id).event({ type: 'state_change', sessionId: id, state: 'working' })
    await w.mgr.inputs.send(id, 'typed by the person')
    w.mgr.inputs.interrupt(id)
    await w.mgr.inputs.send(id, 'again', undefined, FROM)
    // The conversation the tool keeps, which a new process resumes
    handleOf(id).externalId = 'conversation-1'
    handleOf(id).event({ type: 'error', sessionId: id, error: { code: 'adapter_crashed', message: 'gone', retryable: false } })
    await w.mgr.inputs.send(id, 'after the crash', undefined, FROM)
    // Nothing while a turn runs, nor after it
    expect(kept()).toEqual([])
    handleOf(id).answer('done')
    expect(kept()).toEqual([])
  })
})

/*
 * #2133 step 3 (docs/plans/assistant-rename.md): a machine of a later release records the hub's sender under the
 * Assistant's new name, and this build reads it as the hub's in each place it reads the sender
 */
describe("the hub's sender under the Assistant's new name (#2133)", () => {
  let w: CrossWorld
  const RENAMED = { sessionId: '_hub-assistant', name: 'Parent' }
  beforeEach(async () => {
    w = await crossWorld()
  })
  afterEach(() => w.dispose())
  const handleOf = (id: string) => w.adapters.get('claude')!.handles.get(id)!

  it('reaches a session that directs others as the hub’s own words, not as an untrusted source', async () => {
    // The Assistant directs every other session
    const id = (await w.mgr.assistantSlot.assistant()).id
    expect(w.mgr.tools.directs(id)).toBe(true)
    await w.mgr.inputs.send(id, 'an instruction', undefined, RENAMED)
    expect(handleOf(id).sent.at(-1)).toBe('an instruction')
    // A control: another sender's words to the same session are framed as an untrusted source
    handleOf(id).answer('done')
    await w.mgr.inputs.send(id, 'from elsewhere', undefined, { sessionId: 'a-local-session', name: 'Local' })
    expect(handleOf(id).sent.at(-1)).not.toBe('from elsewhere')
  })
})
