import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackgroundTask, NormalizedEvent, StoredMessage } from '@cc/protocol'
import type { HistoryMessage } from '../adapters/contract.js'
import { SERVER_OVERLOADED } from '../adapters/overloaded.js'
import { temporaryFolder } from '../adapters/frames/replay.test-helpers.js'
import { Store } from '../dev-services/store.js'
import { CUT, END, callsIn, callsOf } from './calls-over.test-helpers.js'
import { managerWorld, wtRow } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

let place: ReturnType<typeof temporaryFolder>
beforeEach(() => {
  place = temporaryFolder('cc-calls-over-')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
  place.remove()
})

describe('what the host takes for the end of a call (#3426)', () => {
  const call = (sessionId: string, callId: string): NormalizedEvent => ({ type: 'tool_call', sessionId, callId, summary: { tool: 'Agent', title: callId, paths: [] } })
  const task = (callId: string): BackgroundTask => ({ id: callId, kind: 'agent', description: callId, parentCallId: callId, status: 'running' })

  async function open() {
    const w = managerWorld()
    const project = await trustedProject(w.mgr, place.path)
    const { id } = await w.mgr.starts.createSession({ projectId: project.id, cwd: place.path, tool: 'claude' })
    const calls = () => callsIn(w.store.messages.loadMessages(id))
    const emits = (...events: NormalizedEvent[]) => events.forEach((e) => w.adapter.last!.emitEvent(e))
    void w.mgr.inputs.send(id, 'go')
    return { ...w, id, project, calls, emits }
  }

  it.each<[string, (id: string) => NormalizedEvent]>([
    ['is complete', (sessionId) => ({ type: 'turn_complete', sessionId })],
    ['failed', (sessionId) => ({ type: 'error', sessionId, error: { code: 'internal', message: 'no', retryable: true } })],
  ])('a turn that %s closes the call it leaves, and not one that a running background task names', async (_how, end) => {
    const w = await open()
    w.emits(call(w.id, 'kept'), call(w.id, 'left'), { type: 'background_tasks', sessionId: w.id, live: [task('kept')], ended: [{ ...task('left'), status: 'stopped' }] }, end(w.id))
    expect(callsOf(w.events)).toEqual(['kept runs', 'left runs', `left ${CUT}`, END])
    w.emits({ type: 'tool_result', sessionId: w.id, callId: 'kept', ok: true, summary: 'report' })
    expect(w.calls().filter((c) => c.startsWith('kept'))).toEqual(['kept runs', 'kept done'])
    await w.mgr.tenure.disposeAll()
  })

  it('a limit told in the middle of a turn closes nothing, and the end of that turn closes what began after it too', async () => {
    const w = await open()
    w.emits(call(w.id, 'before'), { type: 'limit_reached', sessionId: w.id }, call(w.id, 'after'))
    expect(w.calls()).toEqual(['before runs', 'after runs'])
    w.emits({ type: 'error', sessionId: w.id, error: { code: 'internal', message: 'You reached your limit', retryable: true } })
    expect(w.calls()).toEqual(['before runs', 'after runs', `before ${CUT}`, `after ${CUT}`])
    await w.mgr.tenure.disposeAll()
  })

  it('a turn that failed for want of capacity closes its call, though Centralu tries that turn again', async () => {
    const w = await open()
    w.emits(call(w.id, 'c1'), { type: 'error', sessionId: w.id, error: { code: 'internal', message: 'at capacity', retryable: true, data: { reason: SERVER_OVERLOADED } } })
    expect(w.mgr.table.meta.get(w.id)!.state).toBe('working')
    expect(w.calls()).toEqual(['c1 runs', `c1 ${CUT}`])
    await w.mgr.tenure.disposeAll()
  })

  it('a card that is asked and answered ends no turn, so the call it is about runs on', async () => {
    const w = await open()
    w.emits(call(w.id, 'c1'), { type: 'approval_request', sessionId: w.id, requestId: 'r', detail: { kind: 'command', command: 'ls', cwd: '/' } }, { type: 'approval_resolved', sessionId: w.id, requestId: 'r', decision: 'allow' })
    expect(w.calls()).toEqual(['c1 runs'])
    await w.mgr.tenure.disposeAll()
  })

  it('a session put to sleep closes the call of a background task that goes with the process', async () => {
    const w = await open()
    w.emits(call(w.id, 'kept'), { type: 'background_tasks', sessionId: w.id, live: [task('kept')] }, { type: 'turn_complete', sessionId: w.id })
    expect(w.calls()).toEqual(['kept runs'])
    w.emits({ type: 'session_live', sessionId: w.id, live: false, reason: 'asleep' })
    expect(w.calls()).toEqual(['kept runs', `kept ${CUT}`])
    await w.mgr.tenure.disposeAll()
  })

  const reads = (lines: HistoryMessage[], meanwhile: () => void = () => {}) => async () => (meanwhile(), lines)
  const line = (callId: string): HistoryMessage => ({ role: 'system', event: call('', callId) as Extract<NormalizedEvent, { type: 'tool_call' }> })

  it('a call read back without its end is over, in an import and in a session that opens again', async () => {
    const w = await open()
    Object.assign(w.adapter, { readExternalHistory: reads([{ role: 'user', text: 'hi' }, line('h1')]) })
    const imported = await w.mgr.starts.createSession({ projectId: w.project.id, cwd: place.path, tool: 'claude', resumeExternalId: 'past' })
    const calls = () => callsIn(w.store.messages.loadMessages(imported.id))
    expect(calls()).toEqual(['h1 runs', `h1 ${CUT}`])
    await w.mgr.processes.sleepSession(imported.id)
    Object.assign(w.adapter, { readExternalHistory: reads([{ role: 'user', text: 'hi' }, line('h1'), { role: 'user', text: 'more' }, line('h2')]) })
    await w.mgr.processes.resumeSession(imported.id)
    expect(calls()).toEqual(['h1 runs', `h1 ${CUT}`, 'h2 runs', `h2 ${CUT}`])
    await w.mgr.tenure.disposeAll()
  })

  it('the result a terminal gave after an import closed its call is added on the next opening, once', async () => {
    const w = await open()
    const past: HistoryMessage[] = [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'I run it', id: 'm1' }, line('h1')]
    Object.assign(w.adapter, { readExternalHistory: reads(past) })
    const imported = await w.mgr.starts.createSession({ projectId: w.project.id, cwd: place.path, tool: 'claude', resumeExternalId: 'past' })
    const calls = () => callsIn(w.store.messages.loadMessages(imported.id))
    expect(calls()).toEqual(['h1 runs', `h1 ${CUT}`])
    const result: HistoryMessage = { role: 'system', event: { type: 'tool_result', sessionId: '', callId: 'h1', ok: true, summary: 'real' } }
    Object.assign(w.adapter, { readExternalHistory: reads([...past, result, { role: 'assistant', text: 'It passed', id: 'm2' }]) })
    for (const _opening of [1, 2]) {
      await w.mgr.processes.sleepSession(imported.id)
      await w.mgr.processes.resumeSession(imported.id)
      expect(calls()).toEqual(['h1 runs', `h1 ${CUT}`, 'h1 done'])
    }
    await w.mgr.tenure.disposeAll()
  })

  it.each(['opens again', 'is imported'])('a turn the agent begins by itself while its history is read keeps its call, in a session that %s', async (how) => {
    const w = await open()
    await w.mgr.processes.closeProcess(w.id, () => {})
    const begins = () => {
      const h = w.adapter.last!
      h.emitEvent({ type: 'state_change', sessionId: h.sessionId, state: 'working' })
      h.emitEvent(call(h.sessionId, 'own'))
    }
    Object.assign(w.adapter, { readExternalHistory: reads([{ role: 'user', text: 'hi' }], begins) })
    if (how === 'opens again') await w.mgr.processes.resumeSession(w.id)
    else await w.mgr.starts.createSession({ projectId: w.project.id, cwd: place.path, tool: 'claude', resumeExternalId: 'past' })
    const h = w.adapter.last!
    const calls = () => callsIn(w.store.messages.loadMessages(h.sessionId))
    expect(calls()).toEqual(['own runs'])
    h.finishTurn()
    expect(calls()).toEqual(['own runs', `own ${CUT}`])
    await w.mgr.tenure.disposeAll()
  })
})

it('the store names the calls without a result among the last 600 rows of a session, whatever their results hold', () => {
  const store = new Store()
  store.projects.addProject({ id: 'p', path: '/p', name: 'p' })
  for (const id of ['a', 'b']) store.sessions.upsertSession(wtRow(id, 'p'))
  const row = (sessionId: string, seq: number, kind: StoredMessage['kind'], payload: object): StoredMessage => ({ sessionId, seq, role: 'system', kind, payload, ts: seq })
  const calls = (seq: number, callId: string, sessionId = 'a') => row(sessionId, seq, 'tool_call', { type: 'tool_call', sessionId, callId, summary: { title: '"callId":"x"' }, input: { callId: 'inner' } })
  const ends = (seq: number, callId: string) => row('a', seq, 'tool_result', { type: 'tool_result', sessionId: 'a', callId, ok: true, summary: `"callId":"open"`, output: '"callId":"open"' })
  store.messages.appendMessages([calls(1, 'open'), calls(2, 'c2'), ends(3, 'c2'), calls(4, 'c4'), row('a', 5, 'tool_call', { name: 'shell' }), calls(6, 'c2', 'b')])
  expect(store.messages.openCalls('a')).toEqual(['open', 'c4'])
  expect(store.messages.openCalls('b')).toEqual(['c2'])
  expect(store.messages.openCalls('none')).toEqual([])
  store.messages.appendMessages([row('a', 601, 'text', { text: 'later' })])
  expect(store.messages.openCalls('a')).toEqual(['c4'])
  store.close()
})
