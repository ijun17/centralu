import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRESET_ASKS, asksAbout, handoffPrompt, sessionLiveDefaults, type NormalizedEvent, type PresetAction, type SessionInfo } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import type { TurnWait } from './turn-wait.js'
import type { HostAskAnswer } from './host-cards.js'
import { HandoffFlow, type HandoffFlowHost } from './handoff-flow.js'
import { SESSION_TEXTS } from '../tools/session-texts.js'

/*
 * The Assistant's handoff_session on its own (#694): the steps a handoff takes, in order, and what each failure on
 * the way leaves (nothing handed off, and the session free to be handed off again). The tool's behaviour over the real
 * manager (the card, the note file, the children it moves) is in handoff-session.test.ts.
 */

let store: Store
let meta: Map<string, SessionInfo>
let turnObservers: Map<string, Set<TurnWait>>
/** Each step the flow took of the manager, in order */
let steps: string[]
let created: Parameters<HandoffFlowHost['createSession']>[0][]
let answer: HostAskAnswer
let auto: boolean
let host: HandoffFlowHost

const target = (extra: Partial<SessionInfo> = {}): SessionInfo => ({
  ...sessionLiveDefaults(),
  id: 't1', projectId: 'p1', kind: 'worker', tool: 'claude', externalId: 'ext-1', name: 'Long run', autoNamed: false, state: 'idle',
  lastReadSeq: 0, lastSeq: 0, createdAt: 1, waitingSince: null, live: true, model: 'opus', effort: 'high', verbosity: 'low', serviceTier: 'priority',
  permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
  ...extra,
}) as SessionInfo

beforeEach(() => {
  store = new Store()
  store.projects.addProject({ id: 'p1', path: '/work/p1', name: 'P1' })
  const t = target()
  store.sessions.upsertSession(t)
  meta = new Map([['t1', t], ['orch', target({ id: 'orch', name: 'Assistant', kind: 'orchestrator', projectId: null, permissionPreset: 'ask' })]])
  turnObservers = new Map()
  steps = []
  created = []
  answer = 'allow'
  auto = false
  host = {
    meta,
    store,
    sessionTexts: SESSION_TEXTS,
    turnObservers,
    toolProblem: async (tool) => {
      steps.push(`toolProblem ${tool}`)
      return tool === 'nope' ? 'no tool is called "nope"' : null
    },
    presetAsks: (_id, action, risky, log) => {
      const asks = asksAbout(auto ? 'auto' : 'ask', action, risky)
      if (!asks && log) steps.push(`allowed ${log}`)
      return asks
    },
    askHost: async (_id, detail) => {
      steps.push(`card ${detail.kind}`)
      return answer
    },
    cwdFor: (m) => `/work/${m.projectId}`,
    exportHandoffRecord: async (id, tool) => {
      steps.push(`record ${id} ${tool}`)
      return { text: 'the record', path: '/data/handoff/p1/t1.md' }
    },
    exportHandoffNote: async (id, after) => {
      steps.push(`note ${id} after ${after}`)
      return { text: 'the note it wrote', path: '/data/handoff/p1/t1.md' }
    },
    send: async (id, text, _a, from) => {
      steps.push(`send ${id} from ${from.name}${text === handoffPrompt() ? ' (the handoff prompt)' : ''}`)
    },
    createSession: async (params) => {
      steps.push('create')
      created.push(params)
      return target({ id: 'heir', name: 'New session', tool: params.tool })
    },
    rename: (id, name) => void steps.push(`rename ${id} ${name}`),
  }
})
afterEach(() => {
  store.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** The flow over `host`, with the waits short enough for a test where one is the point */
const flowOf = (timings = { callMs: 60_000, noteMs: 60_000 }) => new HandoffFlow(host, timings)
/** The target's turn, as the manager hands its events to the waits that read it */
const turnEvent = (e: Record<string, unknown>) => {
  for (const w of turnObservers.get('t1') ?? []) w.onEvent({ sessionId: 't1', ...e } as NormalizedEvent)
}
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})

describe('from the record', () => {
  // A session above the Assistant's own `ask`, so the handoff raises its card (#1509)
  beforeEach(() => void meta.set('t1', target({ permissionPreset: 'auto' })))

  it('asks the person, builds the note, starts the successor with the original\'s settings, and tells the original', async () => {
    quiet()
    const r = await flowOf().handoff('orch', meta.get('t1')!, { instructions: '  keep the tests green  ' })
    expect(r).toEqual({ ok: true, state: 'done', sessionId: 'heir', sessionName: 'Long run', tool: 'claude', mode: 'record', from: 't1', path: '/data/handoff/p1/t1.md' })
    expect(steps).toEqual(['toolProblem claude', 'card other', 'record t1 claude', 'create', 'rename heir Long run'])
    expect(created[0]).toMatchObject({
      projectId: 'p1', cwd: '/work/p1', tool: 'claude', model: 'opus', effort: 'high', verbosity: 'low', serviceTier: 'priority', permissionPreset: 'auto',
      initialFrom: { sessionId: 'orch', name: 'Assistant' },
      handoff: { from: 'Long run', note: 'the record', fromSessionId: 't1' },
    })
    expect(created[0]!.initialPrompt).toContain('keep the tests green')
    // The original's one line is written as the successor is made, with what moved (#2360): the flow gives its words
    expect(created[0]!.handedOffBy('heir')).toEqual({ by: 'Assistant', tool: 'claude', successorId: 'heir', mode: 'record' })
  })

  it('to another tool, carries none of the tool-specific settings', async () => {
    quiet()
    await flowOf().handoff('orch', meta.get('t1')!, { tool: 'codex' })
    expect(steps).toContain('record t1 codex')
    expect(created[0]).toMatchObject({ tool: 'codex', permissionPreset: 'auto' })
    for (const k of ['model', 'effort', 'verbosity', 'serviceTier']) expect(created[0]).not.toHaveProperty(k)
  })

  it('a record that cannot be read hands nothing off, and leaves the session free to try again', async () => {
    quiet()
    const flow = flowOf()
    host.exportHandoffRecord = async () => {
      throw new Error('the transcript is unreadable')
    }
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toEqual({ ok: false, refused: { why: 'failed', error: 'the transcript is unreadable' } })
    expect(created).toEqual([])
    host.exportHandoffRecord = async () => ({ text: 'the record', path: '/p' })
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: true, state: 'done' })
  })

  it('a successor that cannot be created is a failure, with no rename, and the session freed', async () => {
    quiet()
    const flow = flowOf()
    host.createSession = async () => {
      steps.push('create')
      throw new Error('the project folder is gone')
    }
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toEqual({ ok: false, refused: { why: 'failed', error: 'the project folder is gone' } })
    expect(steps.slice(-1)).toEqual(['create'])
    // Asked again, it fails the same way, not as a handoff still under way
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toEqual({ ok: false, refused: { why: 'failed', error: 'the project folder is gone' } })
  })
})

// #1509 (owner, 2026-10-24): the card guards nothing for a session at rest whose preset the Assistant has itself
describe('no card when the handoff guards nothing', () => {
  const callerWith = (permissionPreset: SessionInfo['permissionPreset']) =>
    meta.set('orch', target({ id: 'orch', name: 'Assistant', kind: 'orchestrator', projectId: null, permissionPreset }))

  it('hands off without a card when the successor\'s preset (the original\'s) is within the Assistant\'s', async () => {
    quiet()
    callerWith('ask')
    expect(await flowOf().handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: true, state: 'done' })
    expect(steps).toEqual(['toolProblem claude', 'allowed session_handoff of t1 (record, to claude)', 'record t1 claude', 'create', 'rename heir Long run'])
    callerWith('auto')
    steps = []
    expect(await flowOf().handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: true })
    expect(steps).not.toContain('card other')
  })

  // Re-check RM3: the table alone decides, so a row changed changes the handoff
  it('follows PRESET_ASKS.handoff: an ask row flipped to always cards the handoff it would let through', async () => {
    quiet()
    callerWith('ask')
    const rows = PRESET_ASKS.ask as Record<PresetAction, string>
    const row = rows.handoff
    rows.handoff = 'always'
    try {
      await flowOf().handoff('orch', meta.get('t1')!, {})
      expect(steps).toContain('card other')
    } finally {
      rows.handoff = row
    }
  })

  it('asks when the original\'s preset is above the Assistant\'s, or the Assistant cannot be read', async () => {
    quiet()
    callerWith('ask')
    meta.set('t1', target({ permissionPreset: 'auto' }))
    await flowOf().handoff('orch', meta.get('t1')!, {})
    expect(steps).toContain('card other')
    meta.delete('orch')
    steps = []
    await flowOf().handoff('orch', meta.get('t1')!, {})
    expect(steps).toContain('card other')
  })

  it('agent mode reads the presets again where the successor starts: one raised while it wrote its note is not handed off unasked', async () => {
    quiet()
    callerWith('ask')
    const flow = flowOf()
    const call = flow.handoff('orch', meta.get('t1')!, { mode: 'agent' })
    await vi.waitFor(() => expect(steps).toContain('send t1 from Assistant (the handoff prompt)'))
    meta.set('t1', target({ permissionPreset: 'auto' }))
    turnEvent({ type: 'turn_complete' })
    expect(await call).toEqual({ ok: false, refused: { why: 'presetChanged', name: 'Long run' } })
    expect(created).toEqual([])
  })

  it('refuses a session mid-turn with no card all the same', async () => {
    quiet()
    callerWith('ask')
    meta.set('t1', target({ state: 'working' }))
    expect(await flowOf().handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: false, refused: { why: 'midTurn', sessionId: 't1' } })
    // A card is named in words, as the busy rule names it: the state's own word for one included
    meta.set('t1', target({ state: 'waiting_approval' }))
    expect(await flowOf().handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: false, refused: { why: 'midTurn', sessionId: 't1', busy: 'approval' } })
    expect(steps).toEqual([])
  })

  it('refuses a session at the end of its turn whose own background work still runs (#2158)', async () => {
    quiet()
    callerWith('ask')
    meta.set('t1', target({ state: 'waiting_input', backgroundTasks: [{ id: 'b1', kind: 'shell', description: 'pnpm verify', status: 'running' }] }))
    expect(await flowOf().handoff('orch', meta.get('t1')!, {})).toEqual({ ok: false, refused: { why: 'background', name: 'Long run' } })
    expect(steps).toEqual([])
  })

  it('reads the preset after the tool check: one raised while the tool was checked asks', async () => {
    quiet()
    callerWith('ask')
    host.toolProblem = async () => {
      meta.set('t1', target({ permissionPreset: 'auto' }))
      return null
    }
    answer = 'deny'
    expect(await flowOf().handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: false, refused: { why: 'denied' } })
    expect(steps).toContain('card other')
    expect(created).toEqual([])
  })

  it('a card-free call grants no "always": a session above the Assistant asks next', async () => {
    quiet()
    callerWith('ask')
    const flow = flowOf()
    await flow.handoff('orch', meta.get('t1')!, {})
    // A session above the Assistant asks: nothing carried over from the card-free call
    meta.set('t1', target({ permissionPreset: 'auto' }))
    steps = []
    await flow.handoff('orch', meta.get('t1')!, {})
    expect(steps).toContain('card other')
  })
})

describe('the checks and the card', () => {
  // A session above the Assistant's own `ask`, so the handoff raises its card (#1509)
  beforeEach(() => void meta.set('t1', target({ permissionPreset: 'auto' })))

  it('a tool that cannot start a session is refused before any card', async () => {
    quiet()
    expect(await flowOf().handoff('orch', meta.get('t1')!, { tool: 'nope' as never })).toEqual({ ok: false, refused: { why: 'failed', error: 'no tool is called "nope"' } })
    expect(steps).toEqual(['toolProblem nope'])
  })

  it('a refusal or a withdrawn card hands nothing off, and grants no "always"', async () => {
    quiet()
    const flow = flowOf()
    answer = 'deny'
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toEqual({ ok: false, refused: { why: 'denied', name: 'Long run' } })
    answer = null
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toEqual({ ok: false, refused: { why: 'withdrawn' } })
    expect(steps.filter((s) => s.startsWith('record') || s === 'create')).toEqual([])
    // Neither answer counts for the next call: it is asked again
    answer = 'allow'
    steps = []
    await flow.handoff('orch', meta.get('t1')!, {})
    expect(steps).toContain('card other')
  })

  it('"always" lasts for that Assistant only, once a call passed every check', async () => {
    quiet()
    const flow = flowOf()
    answer = 'always'
    await flow.handoff('orch', meta.get('t1')!, {})
    steps = []
    await flow.handoff('orch', meta.get('t1')!, {})
    expect(steps).not.toContain('card other')
    meta.set('orch2', target({ id: 'orch2', name: 'Other assistant', kind: 'orchestrator', projectId: null, permissionPreset: 'ask' }))
    answer = 'allow'
    await flow.handoff('orch2', meta.get('t1')!, {})
    expect(steps).toContain('card other')
  })

  it('reads the target again after the card: one gone or started on a turn meanwhile is not handed off', async () => {
    quiet()
    const flow = flowOf()
    host.askHost = async () => {
      meta.delete('t1')
      return 'allow'
    }
    const t = target({ permissionPreset: 'auto' })
    expect(await flow.handoff('orch', t, {})).toEqual({ ok: false, refused: { why: 'gone', name: 'Long run' } })
    host.askHost = async () => {
      meta.set('t1', target({ state: 'working', permissionPreset: 'auto' }))
      return 'allow'
    }
    expect(await flow.handoff('orch', t, {})).toMatchObject({ ok: false, refused: { why: 'midTurn', name: 'Long run', busy: 'working' } })
    expect(created).toEqual([])
  })

  it('an Assistant the table asks by the time the call holds the session gets nothing, and the session is free again', async () => {
    quiet()
    const flow = flowOf()
    let reads = 0
    host.presetAsks = () => ++reads > 1
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toEqual({
      ok: false,
      refused: { why: 'presetChanged', name: 'Long run' },
    })
    expect(created).toEqual([])
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: true, state: 'done' })
  })
})

describe('from a note the session writes', () => {
  beforeEach(() => {
    auto = true
    store.messages.appendMessages([{ sessionId: 't1', seq: 7, role: 'assistant', kind: 'text', payload: { text: 'earlier work' }, ts: 7 }])
  })

  it("asks the session as the Assistant, reads the note written after the ask, and stops reading the session's turn", async () => {
    quiet()
    host.send = async (id, text, _a, from) => {
      steps.push(`send ${id} from ${from.name}${text === handoffPrompt() ? ' (the handoff prompt)' : ''}`)
      turnEvent({ type: 'message_delta' })
      turnEvent({ type: 'turn_complete' })
    }
    const r = await flowOf().handoff('orch', meta.get('t1')!, { mode: 'agent' })
    expect(r).toMatchObject({ ok: true, state: 'done', sessionId: 'heir', mode: 'agent' })
    expect(steps.filter((s) => !s.startsWith('allowed') && !s.startsWith('toolProblem'))).toEqual([
      'send t1 from Assistant (the handoff prompt)', 'note t1 after 7', 'create', 'rename heir Long run',
    ])
    expect(created[0]!.handoff.note).toBe('the note it wrote')
    expect(turnObservers.size).toBe(0)
  })

  it('an ask that does not go in hands nothing off', async () => {
    quiet()
    host.send = async () => {
      throw new Error('the session is asleep and would not wake')
    }
    expect(await flowOf().handoff('orch', meta.get('t1')!, { mode: 'agent' })).toEqual({
      ok: false,
      refused: { why: 'askFailed', name: 'Long run', error: 'the session is asleep and would not wake' },
    })
    expect(turnObservers.size).toBe(0)
    expect(created).toEqual([])
  })

  it('a turn that fails, or ends without a note, says which and points at the record', async () => {
    quiet()
    const flow = flowOf()
    host.send = async () => turnEvent({ type: 'error', error: { code: 'internal', message: 'the CLI crashed', retryable: false } })
    expect(await flow.handoff('orch', meta.get('t1')!, { mode: 'agent' })).toEqual({
      ok: false,
      refused: { why: 'noteFailed', name: 'Long run', error: "the agent's turn failed: the CLI crashed" },
    })
    host.send = async () => turnEvent({ type: 'turn_complete' })
    host.exportHandoffNote = async () => null
    expect(await flow.handoff('orch', meta.get('t1')!, { mode: 'agent' })).toEqual({
      ok: false,
      refused: { why: 'noNote', name: 'Long run' },
    })
    expect(created).toEqual([])
    expect(turnObservers.size).toBe(0)
  })

  it('a session deleted while it wrote its note hands nothing off', async () => {
    quiet()
    host.send = async () => {
      meta.delete('t1')
      turnEvent({ type: 'turn_complete' })
    }
    expect(await flowOf().handoff('orch', target(), { mode: 'agent' })).toEqual({
      ok: false,
      refused: { why: 'disappeared', name: 'Long run' },
    })
    expect(steps.some((s) => s.startsWith('note'))).toBe(false)
  })

  it('a note not written within its bound hands nothing off', async () => {
    quiet()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const running = flowOf({ callMs: 60 * 60_000, noteMs: 10 * 60_000 }).handoff('orch', meta.get('t1')!, { mode: 'agent' })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(await running).toMatchObject({ ok: false, refused: { why: 'noteTimeout', name: 'Long run' } })
    expect(turnObservers.size).toBe(0)
  })

  it('past the call bound it answers "still running" and goes on by itself, the session claimed until the run ends', async () => {
    quiet()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const flow = flowOf({ callMs: 1_000, noteMs: 10 * 60_000 })
    const first = flow.handoff('orch', meta.get('t1')!, { mode: 'agent' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await first).toEqual({ ok: true, state: 'writing', sessionId: 't1', sessionName: 'Long run' })
    expect(await flow.handoff('orch', meta.get('t1')!, { mode: 'agent' })).toEqual({ ok: false, refused: { why: 'running', name: 'Long run' } })
    turnEvent({ type: 'turn_complete' })
    await vi.waitFor(() => expect(created).toHaveLength(1))
  })
})
