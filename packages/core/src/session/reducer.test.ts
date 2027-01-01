import { describe, expect, it } from 'vitest'
import { NormalizedEvent, type Interruption } from '@cc/protocol'
import { waitsFor } from './attention.js'
import { applyEvent, initialSession, rename } from './reducer.js'

const NOW = 1_000_000
const s0 = () => initialSession({ tool: 'claude', id: 's1', projectId: 'p1', name: 'new session' })
const ev = (e: Record<string, unknown>) => ({ sessionId: 's1', ...e }) as NormalizedEvent

const TURN: NormalizedEvent[] = [
  ev({ type: 'message_delta', role: 'assistant', text: 'the task ' }),
  ev({ type: 'tool_call', callId: 'c1', summary: { tool: 'Bash', title: 'npm run build', paths: [] } }),
  ev({ type: 'approval_request', requestId: 'r1', detail: { kind: 'command', command: 'npm run build', cwd: '/p' } }),
  ev({ type: 'approval_resolved', requestId: 'r1', decision: 'allow' }),
  ev({ type: 'tool_result', callId: 'c1', ok: true, summary: 'exit 0' }),
  ev({ type: 'usage_update', tokens: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 } }),
  ev({ type: 'turn_complete' }),
]

const WORKING = ev({ type: 'state_change', state: 'working' })
const replay = (events: NormalizedEvent[], now = NOW) => [WORKING, ...events].reduce((s, e) => applyEvent(s, e, now), s0())

describe('replaying an event sequence', () => {
  it('replaying one turn ends in awaiting response', () => {
    const s = replay(TURN)
    expect(s.state).toBe('waiting_input')
    expect(s.pendingApproval).toBeNull()
    expect(s.usage?.outputTokens).toBe(5)
  })

  it('while an approval is requested, waiting_approval + pendingApproval are kept', () => {
    const s = replay(TURN.slice(0, 3))
    expect(s.state).toBe('waiting_approval')
    expect(s.pendingApproval?.requestId).toBe('r1')
  })

  it("a newer host's state this window does not know keeps the session and its open card", () => {
    const unknown = NormalizedEvent.parse({ type: 'state_change', sessionId: 's1', state: 'some_new_state' })
    const before = replay(TURN.slice(0, 3))
    const s = applyEvent(before, unknown, NOW + 1)
    expect(s.state).toBe('waiting_approval')
    expect(s.pendingApproval?.requestId).toBe('r1')
    expect(s.waitingSince).toBe(before.waitingSince)
  })

  it('a resolved for a different requestId does not clear pending', () => {
    const s = applyEvent(replay(TURN.slice(0, 3)), ev({ type: 'approval_resolved', requestId: 'other', decision: 'allow' }), NOW)
    expect(s.pendingApproval?.requestId).toBe('r1')
  })

  it('a replay that is not idempotent is safe too (the same events twice)', () => {
    const once = replay(TURN)
    const twice = replay([...TURN, ...TURN])
    expect(twice.state).toBe(once.state)
  })
})

describe('when a wait started (what the inbox order is based on)', () => {
  it('is recorded on entering a wait', () => {
    const s = replay(TURN, NOW)
    expect(s.waitingSince).toBe(NOW)
  })

  it('keeps the first time across transitions between waiting states', () => {
    let s = applyEvent(s0(), WORKING, NOW)
    s = applyEvent(s, ev({ type: 'approval_request', requestId: 'r', detail: { kind: 'other', raw: '{}' } }), NOW)
    const first = s.waitingSince
    s = applyEvent(s, ev({ type: 'error', error: { code: 'internal', message: 'x', retryable: false } }), NOW + 5000)
    expect(s.waitingSince).toBe(first)
  })

  it('is reset when work resumes', () => {
    let s = replay(TURN)
    s = applyEvent(s, WORKING, NOW + 1000)
    expect(s.state).toBe('working')
    expect(s.waitingSince).toBeNull()
  })
})

describe('approvals and questions arriving right after a resume (if the state table swallows them, the agent is blocked forever)', () => {
  it('an approval_request arriving in idle still waits on the person, and opens no turn', () => {
    const s = applyEvent(s0(), ev({ type: 'approval_request', requestId: 'r9', detail: { kind: 'command', command: 'npm i', cwd: '/p' } }), NOW)
    expect(s.state).toBe('idle')
    expect(waitsFor(s)).toBe('answer')
    expect(s.pendingApproval?.requestId).toBe('r9')
    expect(s.waitingSince).toBe(NOW)
  })

  it('so does a question_request in idle', () => {
    const s = applyEvent(s0(), ev({ type: 'question_request', requestId: 'q9', questions: [{ question: '?', header: '', options: [], multiSelect: false }] }), NOW)
    expect(s.state).toBe('idle')
    expect(waitsFor(s)).toBe('answer')
    expect(s.pendingQuestions).toHaveLength(1)
    expect(s.waitingSince).toBe(NOW)
  })

  it('an approval request arriving in waiting_input (after the turn ended) is not swallowed either', () => {
    const s = applyEvent(replay(TURN), ev({ type: 'approval_request', requestId: 'r10', detail: { kind: 'other', raw: '{}' } }), NOW + 1)
    expect(s.state).toBe('waiting_input')
    expect(waitsFor(s)).toBe('answer')
    expect(s.pendingApproval?.requestId).toBe('r10')
  })
})

describe('an interrupt while waiting for approval (no dead-end states)', () => {
  it('a turn_complete in waiting_approval gets out to waiting_input', () => {
    const s = applyEvent(replay(TURN.slice(0, 3)), ev({ type: 'turn_complete' }), NOW)
    expect(s.state).toBe('waiting_input')
  })

  it('getting out leaves the cards nobody answered or withdrew, and the session still waits for the answer (#3340)', () => {
    const waiting = applyEvent(
      applyEvent(replay(TURN.slice(0, 3)), ev({ type: 'question_request', requestId: 'q1', questions: [] }), NOW),
      ev({ type: 'turn_complete' }),
      NOW,
    )
    expect(waiting.state).toBe('waiting_input')
    expect(waiting.pendingApproval?.requestId).toBe('r1')
    expect(waiting.pendingQuestions.map((q) => q.requestId)).toEqual(['q1'])
    expect(waitsFor(waiting)).toBe('answer')
  })
})

const Q = [{ question: 'Which one?', header: '', options: [], multiSelect: false }]

describe('answering one card while another is still open (the agent is still blocked on the other)', () => {
  const both = () => applyEvent(replay(TURN.slice(0, 3)), ev({ type: 'question_request', requestId: 'q1', questions: Q }), NOW)

  it('resolving the approval keeps the unanswered question card, and the session stays waiting', () => {
    const s = applyEvent(both(), ev({ type: 'approval_resolved', requestId: 'r1', decision: 'allow' }), NOW + 1)
    expect(s.pendingQuestions.map((q) => q.requestId)).toEqual(['q1'])
    expect(s.pendingApproval).toBeNull()
    expect(s.state).toBe('waiting_approval')
    expect(s.waitingSince).toBe(NOW)
  })

  it('answering the question keeps the approval card', () => {
    const s = applyEvent(both(), ev({ type: 'question_resolved', requestId: 'q1' }), NOW + 1)
    expect(s.pendingApproval?.requestId).toBe('r1')
    expect(s.pendingQuestions).toEqual([])
    expect(s.state).toBe('waiting_approval')
  })

  it('answering one of two questions asked at rest keeps the other, and the wait goes with the last', () => {
    const two = applyEvent(
      applyEvent(s0(), ev({ type: 'question_request', requestId: 'q1', questions: Q }), NOW),
      ev({ type: 'question_request', requestId: 'q2', questions: Q }),
      NOW,
    )
    const s = applyEvent(applyEvent(two, ev({ type: 'question_resolved', requestId: 'q1' }), NOW + 1), ev({ type: 'message_delta', text: 'meanwhile' }), NOW + 2)
    expect(s.pendingQuestions.map((q) => q.requestId)).toEqual(['q2'])
    expect(s.waitingSince).toBe(NOW)
    expect(applyEvent(s, ev({ type: 'question_resolved', requestId: 'q2' }), NOW + 3)).toMatchObject({ state: 'idle', pendingQuestions: [], waitingSince: null })
  })

  it('once the last card is answered, the session is working again', () => {
    let s = applyEvent(both(), ev({ type: 'approval_resolved', requestId: 'r1', decision: 'allow' }), NOW + 1)
    s = applyEvent(s, ev({ type: 'question_resolved', requestId: 'q1' }), NOW + 2)
    expect(s.state).toBe('working')
    expect(s.pendingApproval).toBeNull()
    expect(s.pendingQuestions).toEqual([])
    expect(s.waitingSince).toBeNull()
  })
})

describe('a resolve arriving after the turn ended does not restart the session', () => {
  it('in waiting_input it stays waiting_input', () => {
    const s = applyEvent(replay(TURN), ev({ type: 'approval_resolved', requestId: 'r1', decision: 'deny' }), NOW + 1)
    expect(s.state).toBe('waiting_input')
    expect(s.waitingSince).toBe(NOW)
    const q = applyEvent(replay(TURN), ev({ type: 'question_resolved', requestId: 'q1' }), NOW + 1)
    expect(q.state).toBe('waiting_input')
  })

  it('in error it stays error, and the error banner stays up', () => {
    const failed = applyEvent(
      replay(TURN.slice(0, 3)),
      ev({ type: 'error', error: { code: 'adapter_crashed', message: 'gone', retryable: true } }),
      NOW,
    )
    const s = applyEvent(failed, ev({ type: 'approval_resolved', requestId: 'r1', decision: 'deny' }), NOW + 1)
    expect(s.state).toBe('error')
    expect(s.lastError).toBe('gone')
  })

  it('in idle it stays idle', () => {
    expect(applyEvent(s0(), ev({ type: 'question_resolved', requestId: 'q1' }), NOW).state).toBe('idle')
  })
})

describe('a state ends no card: its answer or its withdrawal does (#3340)', () => {
  it('a resume, new work and a limit leave the card and the time it waits since', () => {
    for (const e of [ev({ type: 'state_change', state: 'idle', reason: 'resumed' }), WORKING, ev({ type: 'limit_reached', usedPercent: 100 })]) {
      const s = applyEvent(replay(TURN.slice(0, 3)), e, NOW + 1)
      expect(s).toMatchObject({ pendingApproval: { requestId: 'r1' }, waitingSince: NOW })
      expect(applyEvent(s, ev({ type: 'approval_resolved', requestId: 'r1', decision: 'deny' }), NOW + 2)).toMatchObject({ pendingApproval: null, waitingSince: null })
    }
  })

  it('a request that comes after takes the place of the card', () => {
    const idle = applyEvent(replay(TURN.slice(0, 3)), ev({ type: 'state_change', state: 'idle', reason: 'resumed' }), NOW)
    const again = applyEvent(idle, ev({ type: 'approval_request', requestId: 'r2', detail: { kind: 'command', command: 'ls', cwd: '/' } }), NOW)
    expect(waitsFor(again)).toBe('answer')
    expect(again).toMatchObject({ state: 'idle', pendingApproval: { requestId: 'r2' } })
  })
})

describe('session name', () => {
  it('an automatic name is updated by session_title', () => {
    const s = applyEvent(s0(), ev({ type: 'session_title', title: 'auth refactor' }), NOW)
    expect(s.name).toBe('auth refactor')
  })

  it('automatic updates stop after a manual change', () => {
    const s = applyEvent(rename(s0(), 'the name I chose'), ev({ type: 'session_title', title: 'auto' }), NOW)
    expect(s.name).toBe('the name I chose')
  })

  it('a name the person chose (auto:false) updates a session that is already manual too', () => {
    const once = applyEvent(s0(), ev({ type: 'session_title', title: 'Guard MCP', auto: false }), NOW)
    expect(once).toMatchObject({ name: 'Guard MCP', autoNamed: false })
    const twice = applyEvent(once, ev({ type: 'session_title', title: 'Guard MCP 2', auto: false }), NOW)
    expect(twice.name).toBe('Guard MCP 2')
  })

  it('an automatic name arriving after a name the person chose is dropped', () => {
    const named = applyEvent(s0(), ev({ type: 'session_title', title: 'Guard MCP', auto: false }), NOW)
    const s = applyEvent(named, ev({ type: 'session_title', title: 'This session is being continued…', auto: true }), NOW)
    expect(s.name).toBe('Guard MCP')
  })
})

describe('what it is busy with (activity)', () => {
  const working = () => applyEvent(s0(), ev({ type: 'state_change', state: 'working' }), NOW)

  it('records that it is compacting, but the state is still working', () => {
    const s = applyEvent(working(), ev({ type: 'activity', activity: 'compacting' }), NOW)
    expect(s.activity).toBe('compacting')
    expect(s.state).toBe('working')
  })

  it('activity ends when the turn ends — even if the tool never says it has finished', () => {
    const s = applyEvent(
      applyEvent(working(), ev({ type: 'activity', activity: 'compacting' }), NOW),
      ev({ type: 'turn_complete' }),
      NOW,
    )
    expect(s.activity).toBeNull()
  })

  it('dying of an error while compacting does not leave "Compacting" behind', () => {
    const s = applyEvent(
      applyEvent(working(), ev({ type: 'activity', activity: 'compacting' }), NOW),
      ev({ type: 'error', error: { code: 'adapter_crashed', message: 'process exited', retryable: true } }),
      NOW,
    )
    expect(s.activity).toBeNull()
  })
})

describe('limits, context and errors', () => {
  it('limit_reached leaves the limited state and the information about when it lifts', () => {
    let s = applyEvent(s0(), WORKING, NOW)
    s = applyEvent(s, ev({ type: 'limit_reached', resumeAt: '2026-08-15T14:30:00Z', usedPercent: 21, windowMins: 10080 }), NOW)
    expect(s.state).toBe('limited')
    expect(s.limit).toEqual({ resumeAt: '2026-08-15T14:30:00Z', usedPercent: 21, windowMins: 10080 })
  })

  it('the limit information is cleared on returning to working', () => {
    let s = applyEvent(applyEvent(s0(), WORKING, NOW), ev({ type: 'limit_reached' }), NOW)
    s = applyEvent(s, ev({ type: 'state_change', state: 'working' }), NOW)
    expect(s.limit).toBeNull()
  })

  it('keeps the context gauge values', () => {
    const s = applyEvent(s0(), ev({ type: 'context_update', used: 84000, window: 200000, exactness: 'exact' }), NOW)
    expect(s.context).toEqual({ used: 84000, window: 200000, exactness: 'exact' })
  })

  it('a conversation reset empties the context gauge without moving the state (#304)', () => {
    let s = applyEvent(s0(), WORKING, NOW)
    s = applyEvent(s, ev({ type: 'context_update', used: 15967, window: 200000, exactness: 'exact' }), NOW)
    s = applyEvent(s, ev({ type: 'conversation_reset', trigger: 'clear' }), NOW)
    expect(s.context).toBeNull()
    expect(s.state).toBe('working')
  })

  it('a compaction leaves the gauge to the next reading, whatever size it reports (#3183)', () => {
    const read = applyEvent(s0(), ev({ type: 'context_update', used: 964000, window: 1000000, exactness: 'exact' }), NOW)
    const compacted = applyEvent(read, ev({ type: 'compaction', failed: false, before: 964000, after: 8800 }), NOW)
    expect(compacted.context).toEqual(read.context)
    expect(applyEvent(read, ev({ type: 'compaction', failed: true, reason: 'Not enough messages to compact.' }), NOW).context).toEqual(read.context)
    expect(applyEvent(read, ev({ type: 'compaction', failed: false }), NOW).context).toEqual(read.context)
    expect(applyEvent(s0(), ev({ type: 'compaction', failed: false, before: 964000, after: 8800 }), NOW).context).toBeNull()
  })

  it('an error leaves the error state and its message', () => {
    const s = applyEvent(s0(), ev({ type: 'error', error: { code: 'adapter_crashed', message: 'died', retryable: true } }), NOW)
    expect(s.state).toBe('error')
    expect(s.lastError).toBe('died')
  })

  it('resuming from limited with a message_delta also clears the limit banner', () => {
    let s = applyEvent(s0(), WORKING, NOW)
    s = applyEvent(s, ev({ type: 'limit_reached', resumeAt: '2026-08-15T14:30:00Z' }), NOW)
    s = applyEvent(s, WORKING, NOW + 1000)
    expect(s.state).toBe('working')
    expect(s.limit).toBeNull()
  })

  it('recovering from error clears the lastError banner', () => {
    let s = applyEvent(s0(), ev({ type: 'error', error: { code: 'adapter_crashed', message: 'died', retryable: true } }), NOW)
    s = applyEvent(s, WORKING, NOW + 1000)
    expect(s.state).toBe('working')
    expect(s.lastError).toBeNull()
  })

  it('returning to idle is recovery too — limit and lastError do not remain', () => {
    let s = applyEvent(s0(), ev({ type: 'error', error: { code: 'internal', message: 'x', retryable: false } }), NOW)
    s = applyEvent(s, ev({ type: 'state_change', state: 'idle' }), NOW)
    expect(s.lastError).toBeNull()
  })

  it('an error ends no card: a background agent may still wait for it (#3340)', () => {
    let s = applyEvent(replay(TURN.slice(0, 3)), ev({ type: 'question_request', requestId: 'q1', questions: [{ question: '?', header: '', options: [], multiSelect: false }] }), NOW)
    expect(s.pendingApproval).not.toBeNull()
    expect(s.pendingQuestions).toHaveLength(1)
    s = applyEvent(s, ev({ type: 'error', error: { code: 'adapter_crashed', message: 'process exited', retryable: true } }), NOW)
    expect(s.state).toBe('error')
    expect(s.pendingApproval).not.toBeNull()
    expect(s.pendingQuestions).toHaveLength(1)
  })
})

describe('thinking', () => {
  const thinks = () => replay([ev({ type: 'state_change', state: 'working' }), ev({ type: 'reasoning_delta', estTokens: 50 })])

  it('is on from the first thought, with or without its text, and off when the turn ends', () => {
    expect(replay([ev({ type: 'state_change', state: 'working' })]).thinking).toBe(false)
    expect(thinks().thinking).toBe(true)
    expect(replay([ev({ type: 'state_change', state: 'working' }), ev({ type: 'reasoning_delta', text: '**Reviewing**' })]).thinking).toBe(true)
    expect(applyEvent(thinks(), ev({ type: 'turn_complete' }), NOW).thinking).toBe(false)
  })

  it.each([
    ev({ type: 'message_delta', role: 'assistant', text: 'Done.' }),
    ev({ type: 'tool_call', callId: 'c1', summary: { tool: 'Bash', title: 'ls', paths: [] } }),
    ev({ type: 'tool_result', callId: 'c1', ok: true, summary: '' }),
  ])('is over once the agent goes on: $type', (next) => {
    expect(applyEvent(thinks(), next, NOW).thinking).toBe(false)
  })
})

describe('plan', () => {
  const steps = [
    { text: 'Set up', status: 'completed' as const },
    { text: 'Run', status: 'inProgress' as const },
  ]

  it('the snapshot is replaced, and disappears when the turn ends — left behind, the plan of a finished turn would lie', () => {
    const working = replay([ev({ type: 'state_change', state: 'working' })])
    const p1 = applyEvent(working, ev({ type: 'plan_update', steps: [steps[0]!] }), NOW)
    expect(p1.plan).toEqual([steps[0]])
    const p2 = applyEvent(p1, ev({ type: 'plan_update', steps }), NOW)
    expect(p2.plan).toEqual(steps)
    const done = applyEvent(p2, ev({ type: 'turn_complete' }), NOW)
    expect(done.plan).toBeNull()
  })

  it('survives other events while working', () => {
    const working = replay([ev({ type: 'state_change', state: 'working' })])
    const p = applyEvent(working, ev({ type: 'plan_update', steps }), NOW)
    const after = applyEvent(p, ev({ type: 'message_delta', role: 'assistant', text: 'in progress' }), NOW)
    expect(after.plan).toEqual(steps)
  })
})

describe('the CLI version a session runs (#297)', () => {
  it('starts unknown and takes what the process reports, without touching the state', () => {
    expect(s0().agentVersion).toBeNull()
    const s = replay([...TURN, ev({ type: 'agent_version', version: '2.1.290' })])
    expect(s.agentVersion).toBe('2.1.290')
    expect(s.state).toBe('waiting_input')
  })
})

describe('a session going to sleep and waking (#568)', () => {
  it('follows the host’s word on whether its process runs, keeping its state', () => {
    const turn = replay(TURN)
    const asleep = applyEvent(turn, ev({ type: 'session_live', live: false, reason: 'asleep' }), NOW)
    expect(asleep.live).toBe(false)
    expect(asleep.state).toBe(turn.state)
    expect(applyEvent(asleep, ev({ type: 'session_live', live: true }), NOW).live).toBe(true)
  })
})

describe('why a turn stopped (#698)', () => {
  it('takes the host\'s interruption, and a new turn clears it before the host says so', () => {
    const stopped = replay([ev({ type: 'state_change', state: 'working' }), ev({ type: 'error', error: { code: 'internal', message: 'ECONNREFUSED', retryable: true } }), ev({ type: 'interruption', interruption: { reason: 'network', at: 5 } })])
    expect(stopped).toMatchObject({ state: 'error', interruption: { reason: 'network', at: 5 } })
    expect(applyEvent(stopped, ev({ type: 'state_change', state: 'working' }), NOW).interruption).toBeNull()
    expect(applyEvent(stopped, ev({ type: 'interruption', interruption: null }), NOW).interruption).toBeNull()
  })

  it('a message its session never got stands through a turn until it was seen (#3142)', () => {
    const after = (interruption: Interruption) =>
      replay([ev({ type: 'turn_complete' }), ev({ type: 'interruption', interruption }), WORKING, ev({ type: 'turn_complete' })]).interruption
    const lost: Interruption = { reason: 'interrupted', at: 5, undelivered: true }
    expect(after(lost)).toEqual(lost)
    expect(after({ ...lost, seen: true })).toBeNull()
    expect(after({ reason: 'limit', at: 5, resetAt: 9, undelivered: true })).toEqual(lost)
  })

  it('a reconnecting flag stands while the session works', () => {
    const s = replay([ev({ type: 'state_change', state: 'working' }), ev({ type: 'interruption', interruption: { reason: 'reconnecting', at: 1 } })])
    expect(applyEvent(s, ev({ type: 'activity', activity: 'retrying' }), NOW).interruption).toMatchObject({ reason: 'reconnecting' })
  })
})

describe('an event that changes no fact of the session', () => {
  it('gives back the same summary: text, thinking under way and output of a running call', () => {
    const working = replay([])
    expect(applyEvent(working, ev({ type: 'message_delta', role: 'assistant', text: 'more' }), NOW + 1)).toBe(working)
    expect(applyEvent(working, ev({ type: 'tool_output_delta', callId: 'c1', text: 'a line' }), NOW + 1)).toBe(working)
    const thinking = applyEvent(working, ev({ type: 'reasoning_delta', text: 'hm' }), NOW + 1)
    expect(thinking.thinking).toBe(true)
    expect(applyEvent(thinking, ev({ type: 'reasoning_delta', text: 'still' }), NOW + 2)).toBe(thinking)
  })
})
