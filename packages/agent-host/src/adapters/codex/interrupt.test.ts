import { describe, expect, it, vi, beforeEach } from 'vitest'
import { isInTurn, STOP_NOT_CONFIRMED_LABEL, transition, type NormalizedEvent, type SessionState } from '@cc/protocol'
import { NO_GIT } from './no-git.test-helpers.js'

/**
 * The bug where stop did not work (dogfooding 2026-09-07: "only the tool call stops, and a few
 * seconds later it starts again").
 *
 * The measured cause was one line — `turn/interrupt` was sent with only threadId, and the server
 * **rejected** it with `Invalid request: missing field \`turnId\`` (-32600). That rejection was
 * only piped into an error event, and the turn ran to completion. So there is exactly one thing
 * checked here: **which turn does the stop command point at.**
 */
const state = vi.hoisted(() => ({
  requests: [] as { method: string; params: Record<string, unknown> | undefined }[],
  handlers: null as null | {
    onNotification: (n: { method: string; params?: unknown }) => void
    onServerRequest: (r: { id: number | string; method: string; params?: unknown }) => void
    onExit: (code: number | null, expected: boolean) => void
  },
  /** The turn to load into the turn/start response (the test decides whether the notification or the response comes first) */
  startTurnId: null as string | null,
  /** When set, the turn/start response waits until the test calls it */
  holdStart: null as null | ((release: () => void) => void),
  /** What the adapter answered to the server's requests */
  responses: [] as { id: number | string; result: unknown }[],
  /** When set, `turn/interrupt` is refused with this message */
  interruptRefused: null as string | null,
}))

vi.mock('./client.js', () => ({
  CodexClient: class {
    constructor(handlers: NonNullable<typeof state.handlers>) {
      state.handlers = handlers
    }
    request(method: string, params?: Record<string, unknown>): Promise<unknown> {
      state.requests.push({ method, params })
      if (method === 'turn/interrupt' && state.interruptRefused) return Promise.reject(new Error(state.interruptRefused))
      if (method === 'thread/start') return Promise.resolve({ thread: { id: 't1' } })
      if (method === 'turn/start' && state.startTurnId) {
        const res = { turn: { id: state.startTurnId } }
        const hold = state.holdStart
        if (hold) return new Promise((resolve) => hold(() => resolve(res)))
        return Promise.resolve(res)
      }
      return Promise.resolve({})
    }
    notify(): void {}
    respond(id: number | string, result: unknown): void {
      state.responses.push({ id, result })
    }
    async dispose(): Promise<void> {}
  },
}))

const { CodexAdapter } = await import('./index.js')

const tick = () => new Promise((r) => setTimeout(r, 0))
const interrupts = () => state.requests.filter((r) => r.method === 'turn/interrupt')

beforeEach(() => {
  state.requests.length = 0
  state.responses.length = 0
  state.startTurnId = null
  state.holdStart = null
  state.interruptRefused = null
})

/** The session's state after these events, from idle, through the shared state machine; an illegal move is a failure */
const stateOf = (events: NormalizedEvent[]): SessionState => {
  let s: SessionState = 'idle'
  for (const e of events) {
    const step = transition(s, e)
    expect(step.illegal, `${e.type} from ${s}`).toBe(false)
    s = step.state
  }
  return s
}

async function session(events: NormalizedEvent[] = []) {
  const adapter = new CodexAdapter({ git: NO_GIT })
  return adapter.createSession({ sessionId: 's1', cwd: '/tmp', permissionPreset: 'ask' }, (e) => events.push(e))
}

describe('codex stop — must point at the running turn to work', () => {
  it('takes the turn turn/started reported as the target', async () => {
    const h = await session()
    h.send('a long-running task')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-7' } } })

    h.interrupt()
    expect(interrupts()[0]?.params).toEqual({ threadId: 't1', turnId: 'turn-7' })
  })

  it('stops even when the response arrives before the notification — the case of pressing it very quickly', async () => {
    state.startTurnId = 'turn-9'
    const h = await session()
    h.send('a long-running task')
    await tick()
    await tick()

    h.interrupt()
    expect(interrupts()[0]?.params).toEqual({ threadId: 't1', turnId: 'turn-9' })
  })

  it('a stop after the turn has ended sends nothing anywhere — stopping an ended turn would just come back rejected', async () => {
    const h = await session()
    h.send('a quick task')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-7' } } })
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'turn-7' } } })

    h.interrupt()
    expect(interrupts()).toHaveLength(0)
  })

  /*
   * A short turn can end before its own turn/start response arrives. Taking the id from that late response made the
   * finished turn the target of the next Stop, which sent turn/interrupt for a dead turn and showed "Could not stop".
   */
  it('a turn/start response that arrives after its turn ended does not bring the turn back as the target', async () => {
    state.startTurnId = 'turn-5'
    let release: () => void = () => {}
    state.holdStart = (r) => (release = r)
    const h = await session()
    h.send('a quick task')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-5' } } })
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'turn-5' } } })
    release()
    await tick()

    h.interrupt()
    expect(interrupts()).toHaveLength(0)
  })

  it('a turn that failed (turn/failed) is no longer the target: a Stop after it sends nothing', async () => {
    const h = await session()
    h.send('a task')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-7' } } })
    state.handlers!.onNotification({ method: 'turn/failed', params: { threadId: 't1', turn: { id: 'turn-7' } } })

    h.interrupt()
    expect(interrupts()).toHaveLength(0)
  })

  it('an error of the thread’s own fails a tracked note still waiting, and stops its turn', async () => {
    state.startTurnId = 'turn-3'
    const h = await session()
    let failed: Error | null = null
    void h.sendTracked!('parent note').catch((e: Error) => (failed = e))
    await tick()
    await tick()
    state.handlers!.onNotification({ method: 'error', params: { threadId: 't1', error: { message: 'thread broke' }, willRetry: false } })
    await tick()
    expect(failed).toMatchObject({ message: 'thread broke' })
    expect(interrupts()[0]?.params).toEqual({ threadId: 't1', turnId: 'turn-3' })
  })

  it('stays quiet when pressed on a session that has never sent anything', async () => {
    const h = await session()
    h.interrupt()
    expect(interrupts()).toHaveLength(0)
  })
})

/**
 * An approval card closes when Codex ends its request. Codex ends a request itself when its turn is interrupted or
 * ends, and says so with `serverRequest/resolved`; the card used to stay open with no `approval_resolved`, and an
 * answer went to a request id nobody was waiting on.
 */
describe('codex approval cards close with their request', () => {
  const approval = (id: number, threadId = 't1', turnId = 'turn-7') => ({
    id,
    method: 'item/commandExecution/requestApproval',
    params: { threadId, turnId, itemId: `item-${id}`, command: 'rm -rf build' },
  })
  const asked = (events: NormalizedEvent[]) =>
    events.filter((e): e is Extract<NormalizedEvent, { type: 'approval_request' }> => e.type === 'approval_request').map((e) => e.requestId)
  const closed = (events: NormalizedEvent[]) =>
    events.filter((e): e is Extract<NormalizedEvent, { type: 'approval_resolved' }> => e.type === 'approval_resolved').map((e) => e.requestId)

  async function running(events: NormalizedEvent[]) {
    const h = await session(events)
    h.send('a long-running task')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-7' } } })
    return h
  }

  it('Stop with a card open refuses it to Codex and closes the card, so a late answer reaches nothing', async () => {
    const events: NormalizedEvent[] = []
    const h = await running(events)
    state.handlers!.onServerRequest(approval(41))
    const [card] = asked(events)

    h.interrupt()
    expect(closed(events)).toEqual([card])
    expect(events.find((e) => e.type === 'approval_resolved')).toMatchObject({ decision: 'deny' })
    expect(state.responses).toEqual([{ id: 41, result: { decision: 'decline' } }])
    expect(interrupts()).toHaveLength(1)
    expect(h.respondApproval(card!, 'allow')).toBe(false)
    expect(state.responses).toHaveLength(1)
  })

  it('serverRequest/resolved closes the card it names, and only that one', async () => {
    const events: NormalizedEvent[] = []
    const h = await running(events)
    state.handlers!.onServerRequest(approval(41))
    state.handlers!.onServerRequest(approval(42))
    const [first, second] = asked(events)

    state.handlers!.onNotification({ method: 'serverRequest/resolved', params: { threadId: 't1', requestId: 41 } })
    expect(closed(events)).toEqual([first])
    expect(h.respondApproval(first!, 'allow')).toBe(false)
    expect(state.responses).toEqual([])
    expect(h.respondApproval(second!, 'allow')).toBe(true)
  })

  it('the resolved notice for a card we answered closes nothing twice', async () => {
    const events: NormalizedEvent[] = []
    const h = await running(events)
    state.handlers!.onServerRequest(approval(41))
    h.respondApproval(asked(events)[0]!, 'allow')
    state.handlers!.onNotification({ method: 'serverRequest/resolved', params: { threadId: 't1', requestId: 41 } })
    expect(closed(events)).toHaveLength(1)
  })

  it("a turn that ends closes its own cards, and a child thread's card stays open until its own turn ends", async () => {
    const events: NormalizedEvent[] = []
    const h = await running(events)
    state.handlers!.onServerRequest(approval(41))
    state.handlers!.onServerRequest(approval(42, 'child-1', 'child-turn'))
    const [parent, child] = asked(events)

    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'turn-7' } } })
    expect(closed(events)).toEqual([parent])

    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 'child-1', turn: { id: 'child-turn' } } })
    expect(closed(events)).toEqual([parent, child])
    expect(h.respondApproval(child!, 'allow')).toBe(false)
  })

  it("Stop leaves a child thread's card open: stopping the parent's turn does not stop the child", async () => {
    const events: NormalizedEvent[] = []
    const h = await running(events)
    state.handlers!.onServerRequest(approval(42, 'child-1', 'child-turn'))
    h.interrupt()
    expect(closed(events)).toEqual([])
    expect(state.responses).toEqual([])
  })
})

/**
 * An interrupted turn is not a finished one (#698). A turn Codex ended with `interrupted` went out as `turn_complete`,
 * and the Assistant that gave the work was told "The session ended its turn". Which interrupt it was is told apart
 * too: a Stop from Centralu, or one Codex sent by itself.
 */
describe('codex: how an interrupted turn ends (#698)', () => {
  const ended = (turn: string) =>
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: turn, status: 'interrupted', error: null } } })

  async function midTurn(events: NormalizedEvent[]) {
    const h = await session(events)
    h.send('a long-running task')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-7' } } })
    return h
  }

  it('an interrupt nobody here asked for ends the turn as interrupted by the tool, never as finished, and says so in the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const events: NormalizedEvent[] = []
    await midTurn(events)
    ended('turn-7')
    expect(events.filter((e) => e.type === 'turn_complete')).toEqual([])
    expect(events.filter((e) => e.type === 'state_change' && e.state === 'waiting_input')).toEqual([
      { type: 'state_change', sessionId: 's1', state: 'waiting_input', reason: 'interrupted_by_tool' },
    ])
    expect(log).toHaveBeenCalledWith(expect.stringContaining('turn turn-7 interrupted by Codex, not by a stop from Centralu'))
    log.mockRestore()
  })

  it("a Stop while a note's turn/start is in flight interrupts that turn as ours, not Codex's", async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const events: NormalizedEvent[] = []
    const h = await session(events)
    let release: (() => void) | undefined
    state.startTurnId = 'turn-n'
    state.holdStart = (r) => { release = r }
    void h.sendTracked!('a parent note').catch(() => {})
    await tick()
    expect(release).toBeDefined()
    h.interrupt()
    release!()
    await tick()
    expect(interrupts().map((r) => r.params?.turnId)).toContain('turn-n')
    ended('turn-n')
    expect(events.some((e) => e.type === 'state_change' && e.reason === 'interrupted_by_tool')).toBe(false)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('turn turn-n interrupted by a stop from Centralu'))
    log.mockRestore()
  })

  it("a Stop of ours ends it as the person's stop, which the screen and the Assistant already know", async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const events: NormalizedEvent[] = []
    const h = await midTurn(events)
    h.interrupt()
    ended('turn-7')
    const stops = events.filter((e) => e.type === 'state_change' && e.state === 'waiting_input')
    expect(stops.length).toBeGreaterThan(0)
    expect(stops.every((e) => e.type === 'state_change' && e.reason === 'interrupted')).toBe(true)
    expect(events.filter((e) => e.type === 'turn_complete')).toEqual([])
    expect(log).toHaveBeenCalledWith(expect.stringContaining('turn turn-7 interrupted by a stop from Centralu'))
    log.mockRestore()
  })
})

/**
 * A refused `turn/interrupt` leaves the turn running, and says so as a notice, as Claude does (#1060). As an error it
 * moved the session to `error`, which ended the turn for the host while Codex kept working, and the turn's own
 * `turn/completed` was then an illegal move from `error`. The states are read through the shared state machine.
 */
describe('codex stop that Codex refuses', () => {
  it('keeps the turn working with a notice, and the turn ends as it does', async () => {
    state.interruptRefused = 'turn not found'
    const events: NormalizedEvent[] = []
    const h = await session(events)
    h.send('a long-running task')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-7' } } })
    expect(stateOf(events)).toBe('working')

    h.interrupt()
    await tick()
    expect(events.filter((e) => e.type === 'error')).toEqual([])
    expect(events.flatMap((e) => (e.type === 'notice' && e.label === STOP_NOT_CONFIRMED_LABEL ? [e.text] : []))).toEqual([
      'Could not stop: turn not found. The turn is still running.',
    ])
    expect(stateOf(events)).toBe('working')

    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'turn-7', items: [], status: 'completed' } } })
    expect(stateOf(events)).toBe('waiting_input')
  })
})

/**
 * Every turn ends (#1829): whatever is lost or cut on the way, a session Codex has no turn open for, or with no process, does
 * not read as in a turn. After each step the session's state is read through the shared state machine: in a turn exactly while
 * Codex has one open (null: not checked, a known gap).
 */
describe('every turn ends (#1829)', () => {
  type Handle = Awaited<ReturnType<typeof session>>
  const say = (method: string, params: Record<string, unknown>) => () => state.handlers!.onNotification({ method, params: { threadId: 't1', ...params } })
  const card = () => state.handlers!.onServerRequest({ id: 41, method: 'item/commandExecution/requestApproval', params: { threadId: 't1', turnId: 'turn-7', itemId: 'item-41', command: 'rm -rf build' } })
  const running: [string, (h: Handle) => void, boolean | null][] = [
    ['a message is sent', (h) => h.send('a long-running task'), null],
    ['Codex starts its turn', say('turn/started', { turn: { id: 'turn-7' } }), true],
  ]
  const cases: Record<string, typeof running> = {
    'the app-server exits mid-turn': [...running, ['it exits', () => state.handlers!.onExit(1, false), false]],
    'the app-server exits with a card open': [...running, ['a card is raised', card, true], ['it exits', () => state.handlers!.onExit(1, false), false]],
    'a Stop with a card open': [
      ...running,
      ['a card is raised', card, true],
      ['Stop', (h) => h.interrupt(), true],
      ['Codex ends the turn', say('turn/completed', { turn: { id: 'turn-7', status: 'interrupted' } }), false],
    ],
    'output after the turn ended, then a Stop': [
      ...running,
      ['Codex ends the turn', say('turn/completed', { turn: { id: 'turn-7', status: 'completed' } }), false],
      ['a command starts after it', say('item/started', { turnId: 'turn-7', item: { type: 'commandExecution', id: 'cmd-1', command: 'ls', cwd: '/tmp', status: 'inProgress' } }), false],
      ['Stop', (h) => h.interrupt(), false],
    ],
  }
  for (const [name, steps] of Object.entries(cases)) {
    it(name, async () => {
      const events: NormalizedEvent[] = []
      const h = await session(events)
      for (const [what, act, turnOpen] of steps) {
        act(h)
        await tick()
        if (turnOpen !== null) expect(isInTurn(stateOf(events)), `after: ${what}`).toBe(turnOpen)
      }
    })
  }
  it('output Codex sends after its turn ended is shown, and the session stays at its rest (#1830)', async () => {
    const events: NormalizedEvent[] = []
    await session(events)
    say('turn/started', { turn: { id: 'turn-7' } })()
    say('turn/completed', { turn: { id: 'turn-7', status: 'completed' } })()
    say('item/started', { turnId: 'turn-7', item: { type: 'commandExecution', id: 'cmd-1', command: 'ls', cwd: '/tmp', status: 'inProgress' } })()
    await tick()
    expect(events.some((e) => e.type === 'tool_call')).toBe(true)
    expect(stateOf(events)).toBe('waiting_input')
  })
})
