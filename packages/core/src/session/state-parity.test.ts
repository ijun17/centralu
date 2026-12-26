import { describe, expect, it } from 'vitest'
import { applySessionState, type NormalizedEvent, type SessionInfo, type SessionState } from '@cc/protocol'
import { applyEvent, initialSession, type SessionSummary } from './reducer.js'

const sessionId = 's1'
const ev = (e: Record<string, unknown> & { type: NormalizedEvent['type'] }) => ({ sessionId, ...e }) as NormalizedEvent

const E = {
  delta: ev({ type: 'message_delta', role: 'assistant', text: 'hi' }),
  call: ev({ type: 'tool_call', callId: 'c1', summary: { kind: 'other', title: 'Read' } }),
  result: ev({ type: 'tool_result', callId: 'c1', ok: true, summary: '' }),
  approval: (id: string) => ev({ type: 'approval_request', requestId: id, detail: { kind: 'other', title: 'x' } }),
  approved: (id: string) => ev({ type: 'approval_resolved', requestId: id, decision: 'allow' }),
  question: (id: string) => ev({ type: 'question_request', requestId: id, questions: [] }),
  answered: (id: string) => ev({ type: 'question_resolved', requestId: id }),
  done: ev({ type: 'turn_complete' }),
  limit: ev({ type: 'limit_reached', usedPercent: 100 }),
  error: ev({ type: 'error', error: { code: 'internal', message: 'boom' } }),
  state: (state: SessionState) => ev({ type: 'state_change', state }),
  go: ev({ type: 'state_change', state: 'working' }),
  activity: ev({ type: 'activity', activity: 'compacting' }),
  usage: ev({ type: 'usage_update', tokens: { input: 1, output: 1 } }),
}

const facts = (s: Pick<SessionSummary, 'state' | 'waitingSince' | 'limit' | 'lastError' | 'activity' | 'pendingApproval' | 'pendingQuestions'>) => ({
  state: s.state,
  waitingSince: s.waitingSince,
  limit: s.limit,
  lastError: s.lastError ?? null,
  activity: s.activity,
  approval: s.pendingApproval?.requestId ?? null,
  questions: s.pendingQuestions.map((q) => q.requestId),
})

function run(events: NormalizedEvent[], start: SessionState = 'idle'): ReturnType<typeof facts> {
  let ui = initialSession({ id: sessionId, projectId: 'p', name: 'n', tool: 'claude', state: start })
  const host = {
    id: sessionId, state: start, waitingSince: null, limit: null, activity: null, pendingApproval: null, pendingQuestions: [],
  } as unknown as SessionInfo
  events.forEach((e, i) => {
    const now = 1_000 + i
    ui = applyEvent(ui, e, now)
    applySessionState(host, e, now)
    expect(facts(host), `after ${events.slice(0, i + 1).map((x) => x.type).join(' → ')}`).toEqual(facts(ui))
  })
  return facts(ui)
}

describe('the host keeps the state the window shows', () => {
  it('a failure keeps its text, without the tool’s stderr and at most 600 characters, until the session works again or the error is cleared', () => {
    const failed = (message: string) => ev({ type: 'error', error: { code: 'internal', message } })
    expect(run([E.go, E.error]).lastError).toBe('boom')
    expect(run([E.go, failed('Fake exited (code 1). stderr: a token')]).lastError).toBe('Fake exited (code 1).')
    expect(run([E.go, failed('x'.repeat(5000))]).lastError).toHaveLength(600)
    expect(run([E.go, E.error, E.go]).lastError).toBeNull()
    expect(run([E.go, E.error, E.state('idle')]).lastError).toBeNull()
  })

  it('a question blocks the session, and answering it puts it back to work', () => {
    expect(run([E.go, E.question('q1')]).state).toBe('waiting_approval')
    expect(run([E.go, E.question('q1'), E.answered('q1')]).state).toBe('working')
  })

  it('a turn_complete with no turn changes nothing', () => {
    expect(run([E.done])).toMatchObject({ state: 'idle', waitingSince: null })
  })

  it('a tool result starts nothing: a late one after the turn leaves the session at rest', () => {
    expect(run([E.go, E.done, E.result])).toMatchObject({ state: 'waiting_input', waitingSince: 1_001 })
    expect(run([E.result]).state).toBe('idle')
    expect(run([E.go, E.done, E.delta, E.call]).state).toBe('waiting_input')
    expect(run([E.delta, E.call]).state).toBe('idle')
    expect(run([E.go, E.approval('a1'), E.result])).toMatchObject({ state: 'waiting_approval', approval: 'a1' })
  })

  it('a limit stays until the session leaves limited', () => {
    expect(run([E.limit, E.state('idle')])).toMatchObject({ state: 'idle', limit: { usedPercent: 100 } })
    expect(run([E.go, E.done, E.limit]).state).toBe('waiting_input')
  })

  it('answering one card leaves the session blocked on the other', () => {
    expect(run([E.go, E.approval('a1'), E.question('q1'), E.approved('a1')])).toMatchObject({ state: 'waiting_approval', questions: ['q1'] })
    expect(run([E.go, E.question('q1'), E.question('q2'), E.answered('q1')])).toMatchObject({ state: 'waiting_approval', questions: ['q2'] })
  })

  it('the same question arriving again replaces its card', () => {
    expect(run([E.go, E.question('q1'), E.question('q1')]).questions).toEqual(['q1'])
  })

  it('a limit report does not take a session off the card it waits on', () => {
    expect(run([E.go, E.question('q1'), E.limit])).toMatchObject({ state: 'waiting_approval', waitingSince: 1_001, questions: ['q1'], limit: { usedPercent: 100 } })
  })

  it('a state ends no card, whichever it is, and the wait keeps its beginning (#3340)', () => {
    for (const next of [E.go, E.done, E.error, E.limit, E.state('idle'), E.state('waiting_input')]) expect(run([E.go, E.approval('a1'), E.question('q1'), next])).toMatchObject({ approval: 'a1', questions: ['q1'], waitingSince: 1_001 })
  })

  it('the host\'s own statements read the same: resume, tool change, failed re-attach, a card\'s answer and rest', () => {
    expect(run([E.go, E.limit, E.state('idle')])).toMatchObject({ state: 'idle', waitingSince: null, limit: null })
    expect(run([E.go, E.error, E.state('idle')])).toMatchObject({ state: 'idle', waitingSince: null })
    expect(run([E.go, E.activity, E.done, E.state('idle')])).toMatchObject({ state: 'idle', activity: null })
    expect(run([E.go, E.approval('a1'), E.state('idle')])).toMatchObject({ state: 'idle', approval: 'a1' })
    expect(run([E.go, E.approval('h1'), E.approved('h1'), E.state('working')])).toMatchObject({ state: 'working', approval: null })
    expect(run([E.go, E.done, E.approval('h1'), E.state('waiting_input'), E.approved('h1')])).toMatchObject({ state: 'waiting_input', approval: null })
  })

  it('a host card raised in limited closes back into limited (#673)', () => {
    expect(run([E.go, E.limit, E.approval('h1'), E.state('limited'), E.approved('h1')])).toMatchObject({ state: 'limited', approval: null })
  })

  it('a wait keeps the time it began across waiting states', () => {
    expect(run([E.go, E.approval('a1'), E.done]).waitingSince).toBe(1_001)
  })

  it('agrees on seeded random sequences', () => {
    const pool: NormalizedEvent[] = [
      E.go, E.call, E.result, E.approval('a1'), E.approval('a2'), E.approved('a1'), E.approved('a2'),
      E.question('q1'), E.question('q2'), E.answered('q1'), E.answered('q2'), E.done, E.limit, E.error,
      E.activity, E.usage,
      ...(['idle', 'working', 'waiting_approval', 'waiting_input', 'limited', 'error'] as const).map(E.state),
    ]
    let seed = 428
    const next = () => (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31
    for (let n = 0; n < 400; n++) {
      const start = (['idle', 'working', 'waiting_input'] as const)[Math.floor(next() * 3)]
      run(Array.from({ length: 25 }, () => pool[Math.floor(next() * pool.length)]!), start)
    }
  })
})
