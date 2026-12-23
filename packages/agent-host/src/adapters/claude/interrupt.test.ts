import { afterEach, describe, expect, it, vi } from 'vitest'
import { isInTurn, STOP_NOT_CONFIRMED_LABEL, transition, type NormalizedEvent, type SessionState } from '@cc/protocol'
import { SLOW } from '../../../../../tooling/test-timing.js'
import type { CanUseTool, QueryOptions } from './claude-sdk-fake.test-helpers.js'
import { CLAUDE_CLI, recordedWhere } from './recorded.test-helpers.js'

const cli = vi.hoisted(() => {
  const inbox: unknown[] = []
  let wake: (() => void) | null = null
  const state = { ending: null as { error?: Error } | null }
  return {
    interrupt: async (): Promise<unknown> => undefined,
    written: [] as Record<string, unknown>[],
    canUseTool: null as CanUseTool | null,
    push(m: unknown) {
      inbox.push(m)
      wake?.()
      wake = null
    },
    end(error?: Error) {
      state.ending = error ? { error } : {}
      wake?.()
      wake = null
    },
    async *stream() {
      state.ending = null
      for (;;) {
        while (inbox.length > 0) yield inbox.shift()
        const ending = state.ending as { error?: Error } | null
        if (ending?.error) throw ending.error
        if (ending) return
        await new Promise<void>((r) => (wake = r))
      }
    },
  }
})

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ prompt, options }: { prompt: AsyncIterable<Record<string, unknown>>; options: QueryOptions }) => {
    cli.canUseTool = options.canUseTool ?? null
    void (async () => {
      for await (const u of prompt) cli.written.push(u)
    })()
    return {
      [Symbol.asyncIterator]: () => cli.stream(),
      interrupt: () => cli.interrupt(),
      close: () => {},
      supportedCommands: async () => [],
      getContextUsage: async () => undefined,
    }
  },
}))

const { ClaudeAdapter } = await import('./index.js')

const tick = () => new Promise((r) => setTimeout(r, 5))
const [recordedDelta] = recordedWhere('interrupt', (m) => m.type === 'stream_event' && (m.event as { delta?: { type?: string } }).delta?.type === 'text_delta') as unknown as { event: { delta: object } }[]
const delta = (text: string) => ({ ...recordedDelta, event: { ...recordedDelta!.event, delta: { type: 'text_delta', text } } })
const [interrupted] = recordedWhere('interrupt-tool', (m) => m.type === 'result' && m.subtype === 'error_during_execution')

const stateOf = (events: NormalizedEvent[]): SessionState => {
  let state: SessionState = 'idle'
  for (const e of events) {
    const step = transition(state, e)
    expect(step.illegal, `${e.type} from ${state}`).toBe(false)
    state = step.state
  }
  return state
}

async function session(options: ConstructorParameters<typeof ClaudeAdapter>[0] = {}) {
  const events: NormalizedEvent[] = []
  const handle = await new ClaudeAdapter({ ...CLAUDE_CLI, ...options }).createSession(
    { sessionId: 's1', cwd: '/tmp', permissionPreset: 'auto' },
    (e) => events.push(e),
  )
  return { handle, events, errors: () => events.filter((e) => e.type === 'error') }
}

describe('stopping a turn in Claude (#168)', () => {
  it('does not leave an interrupted error_during_execution as a failure — the same ending for another reason is still a failure', async () => {
    const { handle, events, errors } = await session()
    handle.send('do a long task')
    cli.push(delta('working on it'))
    await tick()
    handle.interrupt()
    cli.push(interrupted)
    await tick()

    expect(errors()).toEqual([])
    expect(events.at(-1)).toMatchObject({ type: 'state_change', state: 'waiting_input', reason: 'interrupted' })

    handle.send('again')
    cli.push(interrupted)
    await tick()
    expect(errors()).toHaveLength(1)
    await handle.dispose()
  })

  it('pressing Stop on an idle session does not swallow a real failure on the next turn', async () => {
    const { handle, errors } = await session()
    handle.interrupt()
    handle.send('do it')
    cli.push(interrupted)
    await tick()
    expect(errors()).toHaveLength(1)
    await handle.dispose()
  })

  it('a whole-response message on the next turn still shows up in the UI, even after stopping mid-write', async () => {
    const { handle, events } = await session()
    handle.send('write something long')
    cli.push(delta('half-written text'))
    await tick()
    handle.interrupt()
    cli.push(interrupted)
    await tick()

    handle.send('/usage')
    cli.push({ type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: 'Usage 42%' }] } })
    await tick()
    expect(events.some((e) => e.type === 'message_delta' && e.text === 'Usage 42%')).toBe(true)
    await handle.dispose()
  })
})

describe('a Stop Claude has not confirmed (interrupt)', () => {
  afterEach(() => {
    cli.interrupt = async () => undefined
  })
  const stoppedStates = (events: NormalizedEvent[]) =>
    events.filter((e) => e.type === 'state_change' && e.state === 'waiting_input' && e.reason === 'interrupted')
  const stopNotices = (events: NormalizedEvent[]) =>
    events.flatMap((e) => (e.type === 'notice' && e.label === STOP_NOT_CONFIRMED_LABEL ? [e.text] : []))
  async function running(options: ConstructorParameters<typeof ClaudeAdapter>[0] = {}) {
    const s = await session(options)
    s.handle.send('do a long task')
    cli.push(delta('working on it'))
    await tick()
    expect(stateOf(s.events)).toBe('working')
    return s
  }

  it("says the turn stopped only at its result, not at the interrupt's answer", async () => {
    let confirm: () => void = () => {}
    cli.interrupt = () => new Promise((resolve) => (confirm = () => resolve(undefined)))
    const { handle, events } = await running()
    handle.interrupt()
    await tick()
    expect(stateOf(events)).toBe('working')

    confirm()
    await tick()
    expect(stateOf(events)).toBe('working')
    cli.push(interrupted)
    await tick()
    expect(stateOf(events)).toBe('waiting_input')
    expect(stoppedStates(events)).toHaveLength(1)
    await handle.dispose()
  })

  it('a rejected interrupt keeps the turn working, says why in a notice, and its own ending is its own', async () => {
    cli.interrupt = async () => {
      throw new Error('the control request was lost')
    }
    const { handle, events, errors } = await running()
    handle.interrupt()
    await tick()

    expect(stateOf(events)).toBe('working')
    expect(errors()).toEqual([])
    expect(stopNotices(events)).toEqual(['Could not stop: the control request was lost. The turn is still running.'])
    cli.push(delta(' and more'))
    cli.push(interrupted)
    await tick()
    expect(errors()).toHaveLength(1)
    expect(stateOf(events)).toBe('error')
    await handle.dispose()
  })

  it("the stopped turn's result confirms the stop when the interrupt's answer never comes", async () => {
    cli.interrupt = () => new Promise(() => {})
    const { handle, events } = await running({ stopConfirmMs: 20 })
    handle.interrupt()
    cli.push(interrupted)
    await vi.waitFor(() => expect(stoppedStates(events)).toHaveLength(1), { timeout: 5_000 * SLOW })
    await new Promise((r) => setTimeout(r, 60))
    expect(stopNotices(events)).toEqual([])
    expect(stateOf(events)).toBe('waiting_input')
    await handle.dispose()
  })

  it('a Stop pressed with no turn running is said at once, as before', async () => {
    cli.interrupt = () => new Promise(() => {})
    const { handle, events } = await session()
    handle.interrupt()
    expect(stoppedStates(events)).toHaveLength(1)
    await handle.dispose()
  })

  it('a turn that does not end is said in a notice once its bound passes, in every tool\'s words; the turn stays working, and its result still stops it', async () => {
    let confirm: () => void = () => {}
    cli.interrupt = () => new Promise((resolve) => (confirm = () => resolve(undefined)))
    const { handle, events, errors } = await running({ stopConfirmMs: 20 })
    handle.interrupt()

    await vi.waitFor(() => expect(stopNotices(events)).toHaveLength(1), { timeout: 5_000 * SLOW })
    expect(stopNotices(events)).toEqual(['Claude Code has not confirmed the stop; the turn may still be running.'])
    expect(errors()).toEqual([])
    expect(stateOf(events)).toBe('working')

    confirm()
    cli.push(interrupted)
    await tick()
    expect(stateOf(events)).toBe('waiting_input')
    expect(stoppedStates(events)).toHaveLength(1)
    await handle.dispose()
  })

  it('a second Stop joins the first: one bound, and its result says stopped once', async () => {
    const answers: (() => void)[] = []
    cli.interrupt = () => new Promise((resolve) => answers.push(() => resolve(undefined)))
    const { handle, events } = await running({ stopConfirmMs: 10_000 })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      handle.interrupt()
      vi.advanceTimersByTime(6_000)
      handle.interrupt()
      expect(answers).toHaveLength(2)
      vi.advanceTimersByTime(4_001)
      expect(stopNotices(events)).toHaveLength(1)
      vi.advanceTimersByTime(6_500)
      expect(stopNotices(events)).toHaveLength(1)
      expect(stateOf(events)).toBe('working')
    } finally {
      vi.useRealTimers()
    }
    for (const answer of answers) answer()
    cli.push(interrupted)
    await tick()
    expect(stoppedStates(events)).toHaveLength(1)
    expect(stopNotices(events)).toHaveLength(1)
    await handle.dispose()
  })

  it('a Stop pressed after the bound was said starts it again, and the result still stops the turn', async () => {
    const answers: (() => void)[] = []
    cli.interrupt = () => new Promise((resolve) => answers.push(() => resolve(undefined)))
    const { handle, events } = await running({ stopConfirmMs: 10_000 })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      handle.interrupt()
      vi.advanceTimersByTime(10_001)
      expect(stopNotices(events)).toHaveLength(1)
      handle.interrupt()
      vi.advanceTimersByTime(9_000)
      expect(stopNotices(events)).toHaveLength(1)
      vi.advanceTimersByTime(1_001)
      expect(stopNotices(events)).toHaveLength(2)
      expect(stateOf(events)).toBe('working')
    } finally {
      vi.useRealTimers()
    }
    answers[0]!()
    cli.push(interrupted)
    await tick()
    expect(stoppedStates(events)).toHaveLength(1)
    expect(stateOf(events)).toBe('waiting_input')
    await handle.dispose()
  })

  it.each([
    ['a failed result', [{ type: 'result', subtype: 'error_max_turns', is_error: true, modelUsage: {} }]],
    [
      'a usage limit',
      [
        { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 2_000_000_000, rateLimitType: 'five_hour' } },
        { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'limit reached', modelUsage: {} },
      ],
    ],
  ])('a turn that ends in %s while a Stop waits ends as it did: no stopped after it, no notice later', async (_name, ending) => {
    cli.interrupt = () => new Promise(() => {})
    const { handle, events } = await running({ stopConfirmMs: 20 })
    handle.interrupt()
    for (const m of ending) cli.push(m)
    await tick()
    expect(['error', 'limited']).toContain(stateOf(events))
    expect(stoppedStates(events)).toEqual([])
    await new Promise((r) => setTimeout(r, 60))
    expect(stopNotices(events)).toEqual([])
    expect(stoppedStates(events)).toEqual([])
    await handle.dispose()
  })

  it("a refusal of one Stop is not the verdict while another Stop's interrupt may still land", async () => {
    const pending: { resolve: () => void; reject: (e: Error) => void }[] = []
    cli.interrupt = () => new Promise((resolve, reject) => pending.push({ resolve: () => resolve(undefined), reject }))
    const { handle, events } = await running()
    handle.interrupt()
    handle.interrupt()
    pending[0]!.reject(new Error('busy'))
    await tick()
    expect(stopNotices(events)).toEqual([])
    pending[1]!.resolve()
    cli.push(interrupted)
    await tick()
    expect(stateOf(events)).toBe('waiting_input')
    await handle.dispose()
  })
})

describe('every turn ends (#1829)', () => {
  const said = (uuid: string, text: string) => ({ type: 'assistant', user_message_uuid: uuid, parent_tool_use_id: null, message: { id: `m-${uuid}`, role: 'assistant', content: [{ type: 'text', text }] } })
  const ended = (uuids: string[]) => ({ type: 'result', subtype: 'success', is_error: false, result: '', user_message_uuids: uuids, modelUsage: {} })
  const lastInput = () => String(cli.written.at(-1)?.uuid)
  const card = () => void cli.canUseTool!('Bash', { command: 'rm -rf build' }, { toolUseID: 'tu-1', signal: new AbortController().signal }).catch(() => {})
  type Step = [what: string, act: (h: Awaited<ReturnType<InstanceType<typeof ClaudeAdapter>['createSession']>>) => void, turnOpen: boolean]
  const running: Step[] = [
    ['a message is sent', (h) => h.send('do a long task'), true],
    ['the model answers', () => cli.push(delta('working on it')), true],
  ]
  const cases: Record<string, Step[]> = {
    'the process exits mid-turn': [...running, ['the stream ends', () => cli.end(), false]],
    'the process fails mid-turn': [...running, ['the stream throws', () => cli.end(new Error('killed')), false]],
    'the process exits with a card open': [...running, ['a card is raised', card, true], ['the stream ends', () => cli.end(), false]],
    'a Stop with a card open': [...running, ['a card is raised', card, true], ['Stop', (h) => h.interrupt(), true], ['its result', () => cli.push(interrupted), false]],
    'a quiet input the CLI ran a turn for': [
      ['a quiet input is sent', (h) => h.send('<centralu-nudge/>', { quiet: true }), false],
      ['the CLI runs a turn for it', () => cli.push(said(lastInput(), 'carrying on')), true],
      ['its result', () => cli.push(ended([lastInput()])), false],
    ],
    'a turn for an input the host did not send': [
      ['the CLI runs a turn of its own', () => cli.push(said('00000000-0000-4000-8000-000000000001', 'a task finished')), true],
      ['its result', () => cli.push(ended(['00000000-0000-4000-8000-000000000001'])), false],
    ],
  }
  for (const [name, steps] of Object.entries(cases)) {
    it(name, async () => {
      cli.written.length = 0
      const events: NormalizedEvent[] = []
      const handle = await new ClaudeAdapter(CLAUDE_CLI).createSession({ sessionId: 's1', cwd: '/tmp', permissionPreset: 'ask' }, (e) => events.push(e))
      for (const [what, act, turnOpen] of steps) {
        act(handle)
        await tick()
        await vi.waitFor(() => expect(isInTurn(stateOf(events)), `after: ${what}`).toBe(turnOpen), { timeout: 2_000 * SLOW })
      }
      await handle.dispose()
    })
  }
})
