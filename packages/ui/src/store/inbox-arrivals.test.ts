import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Interruption, NormalizedEvent } from '@cc/protocol'
import { MockPlatform } from '@cc/platform/mock'
import { notifyPolicyOf } from '@cc/protocol/client'

const claimed = vi.hoisted(() => ({ keys: [] as string[], hold: null as Promise<void> | null }))
vi.mock('../app/notice-claim.js', () => ({
  firstToRaise: async (key: string) => {
    const first = !claimed.keys.includes(key)
    claimed.keys.push(key)
    await claimed.hold
    return first
  },
}))

const { useStore } = await import('./store.js')
const { computeInbox } = await import('./inbox.js')
const { appInfo, resetStore, sessionInfo, trustedProject } = await import('./store.test-helpers.js')

beforeEach(() => {
  resetStore()
  claimed.keys = []
  claimed.hold = null
})

const send = (e: object) => useStore.getState().dispatchEvent(e as NormalizedEvent)
const lines = () => useStore.getState().raised.map((r) => r.line)
const settled = () => new Promise((r) => setTimeout(r, 0))
const ask = (sessionId: string, requestId: string) => send({ type: 'approval_request', sessionId, requestId, detail: { kind: 'command', command: 'make', cwd: '/' } })
const question = (sessionId: string, requestId: string) => send({ type: 'question_request', sessionId, requestId, questions: [{ question: 'Which one?', header: '', options: [], multiSelect: false }] })
const fails = (sessionId: string, seq: number, message = 'the API key is not valid') => send({ type: 'error', sessionId, seq, error: { code: 'internal', message, retryable: false } })
const stops = (sessionId: string, seq: number, interruption: Omit<Interruption, 'at'>) => {
  send({ type: 'interruption', sessionId, interruption: { at: 5, ...interruption } })
  fails(sessionId, seq)
}

async function working(...ids: string[]): Promise<MockPlatform> {
  const mock = new MockPlatform()
  for (const id of ids) mock.heldSessions.set(id, sessionInfo(id, { state: 'working', name: `Session ${id}` }))
  await useStore.getState().attach(mock)
  useStore.setState({ appFocused: false })
  return mock
}

describe('what notifies as a row arrives (owner, 2026-12-22)', () => {
  it('an approval, a question and an error, each once, in the row’s own words, on the desktop and in the header', async () => {
    const mock = await working('a', 'q', 'e')
    ask('a', 'r1')
    question('q', 'q1')
    fails('e', 3)
    await vi.waitFor(() => expect(mock.alerts).toHaveLength(3))
    expect(mock.notifications).toEqual([
      { title: 'Question from Centralu', body: 'Session a asks for approval' },
      { title: 'Question from Centralu', body: 'Session q asks: Which one?' },
      { title: 'Mail from Centralu', body: 'Session e stopped with an error: the API key is not valid' },
    ])
    expect(mock.alerts.map((a) => a.kind)).toEqual(['approval', 'approval', 'error'])
    expect(lines()).toEqual(mock.notifications.map((n) => n.body))
    ask('a', 'r1')
    send({ type: 'usage_update', sessionId: 'e', tokens: { input: 1, output: 1 } })
    await settled()
    expect(mock.notifications).toHaveLength(3)
    send({ type: 'approval_resolved', sessionId: 'a', requestId: 'r1', decision: 'allow' })
    ask('a', 'r2')
    await vi.waitFor(() => expect(mock.notifications).toHaveLength(4))
  })

  it('a finished turn makes no row, no line, no sound and no desktop notification', async () => {
    const mock = await working('d')
    send({ type: 'turn_complete', sessionId: 'd', seq: 4 })
    await settled()
    expect(computeInbox(useStore.getState())).toEqual([])
    expect([lines(), mock.notifications, mock.alerts]).toEqual([[], [], []])
  })

  it('a stop the session goes on from is listed silently; giving up notifies', async () => {
    const mock = await working('n')
    stops('n', 3, { reason: 'network', autoContinue: { tries: 0 } })
    await settled()
    expect(computeInbox(useStore.getState()).map((i) => i.id)).toEqual(['n'])
    expect([lines(), mock.notifications]).toEqual([[], []])
    send({ type: 'interruption', sessionId: 'n', interruption: { reason: 'network', at: 5, gaveUpAfter: 5 } })
    await vi.waitFor(() => expect(mock.notifications).toEqual([{ title: 'Mail from Centralu', body: 'Session n stopped: the network was lost. Centralu gave up after 5 tries' }]))
  })

  it('a tool retrying for long is listed silently; the error it ends with notifies', async () => {
    const mock = await working('r')
    send({ type: 'interruption', sessionId: 'r', interruption: { reason: 'reconnecting', at: 5 } })
    await settled()
    expect(computeInbox(useStore.getState()).map((i) => i.id)).toEqual(['r'])
    expect(mock.notifications).toEqual([])
    send({ type: 'interruption', sessionId: 'r', interruption: null })
    fails('r', 3)
    await vi.waitFor(() => expect(mock.notifications).toHaveLength(1))
  })

  it('a message its session never got is listed again after a turn others started, notifies once, and goes with the next message (#3142)', async () => {
    const mock = await working('u')
    const listed = () => computeInbox(useStore.getState()).map((i) => i.id)
    const interruption = { reason: 'interrupted' as const, at: 5, undelivered: true }
    mock.emit({ type: 'interruption', sessionId: 'u', interruption })
    mock.emit({ type: 'state_change', sessionId: 'u', state: 'waiting_input', reason: 'interrupted' })
    await vi.waitFor(() => expect(mock.notifications.map((n) => n.body)).toEqual(['Session u stopped before it got your message. Send it again']))
    const ends: NormalizedEvent[] = [{ type: 'turn_complete', sessionId: 'u' }, { type: 'state_change', sessionId: 'u', state: 'waiting_input', reason: 'interrupted' }]
    for (const end of ends) {
      mock.emit({ type: 'state_change', sessionId: 'u', state: 'working' })
      expect(listed()).toEqual([])
      mock.emit(end)
      await settled()
      expect(listed()).toEqual(['u'])
    }
    expect(mock.heldSessions.get('u')?.interruption).toEqual(interruption)
    expect(claimed.keys).toHaveLength(1)
    await useStore.getState().send('u', 'and the docs')
    expect(listed()).toEqual([])
    expect(mock.heldSessions.get('u')?.interruption).toBeNull()
  })

  it.each([['at rest', 'rest'], ['in a turn others started', 'turn']])('a crash %s notifies over a lost message that was listed before, once (#3142)', async (_, id) => {
    const mock = await working(id)
    mock.emit({ type: 'interruption', sessionId: id, interruption: { reason: 'interrupted', at: 5, undelivered: true } })
    mock.emit({ type: 'state_change', sessionId: id, state: 'waiting_input', reason: 'interrupted' })
    await vi.waitFor(() => expect(mock.notifications).toHaveLength(1))
    if (id === 'turn') mock.emit({ type: 'state_change', sessionId: id, state: 'working' })
    mock.emit({ type: 'interruption', sessionId: id, interruption: { reason: 'interrupted', at: 9, undelivered: true } })
    fails(id, 3)
    await vi.waitFor(() => expect(mock.notifications).toHaveLength(2))
    fails(id, 4)
    await settled()
    expect(mock.notifications).toHaveLength(2)
  })

  it.each([['at rest', 'waiting_input'], ['in a turn', 'working']] as const)('a crash %s that lost the message itself notifies once (#3166)', async (_, state) => {
    const mock = await working(`lost-${state}`)
    const sessionId = `lost-${state}`
    if (state !== 'working') mock.emit({ type: 'state_change', sessionId, state })
    const interruption = { reason: 'interrupted' as const, at: 7, undelivered: true }
    mock.emit({ type: 'interruption', sessionId, interruption })
    mock.emit({ type: 'interruption', sessionId, interruption })
    fails(sessionId, 3)
    await settled()
    const said = state === 'working' ? 'stopped with an error: the API key is not valid. It did not get your message. Send it again' : 'stopped before it got your message. Send it again'
    expect(mock.notifications.map((n) => n.body)).toEqual([`Session ${sessionId} ${said}`])
    expect(computeInbox(useStore.getState()).map((i) => i.id)).toEqual([sessionId])
    expect([...new Set(claimed.keys)]).toEqual([`loss:${sessionId}:at 7`])
  })

  it.each<[string, Omit<Interruption, 'at'>, saysStop: boolean]>([
    ['a stop', { reason: 'limit' }, false],
    ['a wait', { reason: 'limit', autoContinue: { at: 90, tries: 0 } }, true],
    ['a wait whose hand-over says nothing', { reason: 'limit', autoContinue: { at: 91, tries: 0 } }, false],
  ])('a loss that a window opened with, under %s, notifies of nothing as the next turn takes the stop away (#3166)', async (_, stop, saysStop) => {
    const mock = new MockPlatform()
    const sessionId = `held-${stop.autoContinue?.at ?? 'stop'}`
    const loss = { at: 17, undelivered: true }
    mock.heldSessions.set(sessionId, sessionInfo(sessionId, { state: 'error', interruption: { ...stop, ...loss } }))
    useStore.setState({ appFocused: false })
    await useStore.getState().attach(mock)
    if (saysStop) mock.emit({ type: 'interruption', sessionId, interruption: { reason: stop.reason, ...loss } })
    mock.emit({ type: 'interruption', sessionId, interruption: { reason: 'interrupted', ...loss } })
    await settled()
    mock.emit({ type: 'state_change', sessionId, state: 'working' })
    mock.emit({ type: 'turn_complete', sessionId })
    await settled()
    expect(computeInbox(useStore.getState()).map((i) => i.id)).toEqual([sessionId])
    expect([mock.notifications, claimed.keys]).toEqual([[], saysStop ? [`stop:limit:${sessionId}:at 17`] : []])
  })

  it('a crash at rest over a lost message the person has seen notifies once (#3193)', async () => {
    const mock = new MockPlatform()
    const interruption = { reason: 'interrupted' as const, at: 5, undelivered: true, seen: true }
    mock.heldSessions.set('seen', sessionInfo('seen', { state: 'error', name: 'Session seen', interruption }))
    await useStore.getState().attach(mock)
    useStore.setState({ appFocused: false })
    mock.emit({ type: 'interruption', sessionId: 'seen', interruption: null })
    fails('seen', 4)
    await settled()
    expect(mock.notifications).toHaveLength(1)
  })

  it('a limit over a lost message notifies once with both, for each session, and not again after the next turn (#3166)', async () => {
    const mock = await working('l1', 'l2')
    const interruption = { reason: 'limit' as const, at: 11, undelivered: true }
    for (const sessionId of ['l1', 'l2']) {
      mock.emit({ type: 'interruption', sessionId, interruption })
      mock.emit({ type: 'limit_reached', sessionId })
      fails(sessionId, 3, "You've hit your session limit")
    }
    await settled()
    const both = (id: string) => `Session ${id} stopped at its usage limit. It did not get your message. Send it again`
    expect(mock.notifications.map((n) => n.body)).toEqual([both('l1'), both('l2')])
    mock.emit({ type: 'state_change', sessionId: 'l1', state: 'working' })
    mock.emit({ type: 'turn_complete', sessionId: 'l1' })
    await settled()
    expect(mock.notifications).toHaveLength(2)
    expect(computeInbox(useStore.getState()).find((i) => i.id === 'l1')?.interruption).toEqual({ reason: 'interrupted', at: 11, undelivered: true })
    expect(mock.heldSessions.get('l1')?.interruption).toEqual({ reason: 'interrupted', at: 11, undelivered: true })
  })

  it('a message lost under a stop that is listed already notifies (#3166)', async () => {
    const mock = await working('s1')
    stops('s1', 3, { reason: 'network' })
    await vi.waitFor(() => expect(mock.notifications).toHaveLength(1))
    send({ type: 'interruption', sessionId: 's1', interruption: { reason: 'network', at: 13, undelivered: true } })
    await settled()
    expect(mock.notifications.map((n) => n.body).slice(1)).toEqual(['Session s1 stopped: the network was lost. It did not get your message. Send it again'])
  })

  it.each<[string, Omit<Interruption, 'reason'>]>([
    ['Centralu gives up', { at: 30, gaveUpAfter: 5 }],
    ['the wait is taken away', { at: 20 }],
  ])('a message lost under a wait notifies when it is lost, not as the session waits again, and the stop once when %s (#3193)', async (_, end) => {
    const mock = await working('w1')
    const lost = { reason: 'network' as const, undelivered: true }
    const bodies = () => mock.notifications.map((n) => n.body)
    stops('w1', 3, { reason: 'network', autoContinue: { tries: 0 } })
    send({ type: 'interruption', sessionId: 'w1', interruption: { ...lost, at: 13, autoContinue: { tries: 0 } } })
    await settled()
    const said = ['Session w1 lost the network. It continues when the network is back. It did not get your message. Send it again']
    expect(bodies()).toEqual(said)
    send({ type: 'state_change', sessionId: 'w1', state: 'working' })
    send({ type: 'interruption', sessionId: 'w1', interruption: { ...lost, at: 20, autoContinue: { tries: 1 } } })
    fails('w1', 4)
    await settled()
    expect(bodies()).toEqual(said)
    for (const at of [end.at, end.at + 1]) send({ type: 'interruption', sessionId: 'w1', interruption: { ...lost, ...end, at } })
    await settled()
    expect(bodies().slice(1)).toEqual([`Session w1 stopped: the network was lost. ${end.gaveUpAfter ? 'Centralu gave up after 5 tries. ' : ''}It did not get your message. Send it again`])
  })

  it('a message lost in a turn is not said by what comes under a card of that turn, and once when the turn ends (#3193)', async () => {
    await working('t1')
    send({ type: 'interruption', sessionId: 't1', interruption: { reason: 'interrupted', at: 23, undelivered: true } })
    ask('t1', 'r1')
    expect(useStore.getState().takeRaised().map((r) => r.line)).toEqual(['Session t1 asks for approval'])
    send({ type: 'activity', sessionId: 't1', activity: null })
    expect(lines()).toEqual([])
    send({ type: 'approval_resolved', sessionId: 't1', requestId: 'r1', decision: 'allow' })
    send({ type: 'turn_complete', sessionId: 't1' })
    expect(lines()).toEqual(['Session t1 stopped before it got your message. Send it again'])
  })

  it.each(['its session was deleted and is back', 'its session was gone from a list and is back', 'a reconnect skipped the end of that turn'])('a message lost in a turn raises nothing after a later turn when %s (#3193)', async (how) => {
    const mock = await working('g1')
    const interruption = { reason: 'interrupted' as const, at: 25, undelivered: true }
    const later = sessionInfo('g1', { state: 'working', name: 'Session g1', interruption })
    const held = () => useStore.getState().sessions.g1
    const reconnect = () => {
      mock.setConnectionState('disconnected')
      mock.setConnectionState('connected')
    }
    send({ type: 'interruption', sessionId: 'g1', interruption })
    expect(held()?.lostInTurn).toBe(true)
    if (how.startsWith('its session was deleted')) {
      send({ type: 'session_deleted', sessionId: 'g1' })
      send({ type: 'session_created', sessionId: 'g1', session: later })
    } else {
      if (how.startsWith('its session was gone')) {
        mock.heldSessions.delete('g1')
        reconnect()
        await vi.waitFor(() => expect(held()).toBeUndefined())
      }
      mock.heldSessions.set('g1', later)
      reconnect()
      await vi.waitFor(() => expect(held()?.lostInTurn).toBe(false))
    }
    send({ type: 'turn_complete', sessionId: 'g1' })
    await settled()
    expect(computeInbox(useStore.getState()).map((i) => i.id)).toEqual(['g1'])
    expect([lines(), mock.notifications]).toEqual([[], []])
  })

  it('a card over a lost message notifies, and one replaced at once only as the card that stands (#3166)', async () => {
    const mock = await working('c1')
    const listed = { reason: 'interrupted' as const, at: 21, undelivered: true }
    mock.emit({ type: 'interruption', sessionId: 'c1', interruption: listed })
    mock.emit({ type: 'turn_complete', sessionId: 'c1' })
    await settled()
    mock.emit({ type: 'state_change', sessionId: 'c1', state: 'working' })
    ask('c1', 'r1')
    ask('c1', 'r2')
    await settled()
    expect(mock.notifications.map((n) => n.body)).toEqual(['Session c1 stopped before it got your message. Send it again', 'Session c1 asks for approval'])
  })

  it('a stop the person has seen is said in the header when it comes again (#3166)', async () => {
    await working('v1')
    stops('v1', 3, { reason: 'quit' })
    await settled()
    send({ type: 'interruption', sessionId: 'v1', interruption: { reason: 'quit', at: 5, seen: true } })
    await settled()
    expect(lines()).toHaveLength(1)
    useStore.setState({ raised: [] })
    send({ type: 'interruption', sessionId: 'v1', interruption: { reason: 'quit', at: 6 } })
    await settled()
    expect(lines()).toEqual(['Session v1 stopped because Centralu quit or restarted'])
  })

  it.each([['in front', true, []], ['behind another app', false, ['Session o1 stopped because Centralu quit or restarted']]] as const)('a stop on screen is said only when the app is not in front, and a card always: %s', async (_, appFocused, stop) => {
    const mock = await working('o1')
    useStore.setState({ appFocused, view: 'focus', focusedSessionId: 'o1' })
    stops('o1', 3, { reason: 'quit' })
    expect(lines()).toEqual(stop)
    mock.emit({ type: 'state_change', sessionId: 'o1', state: 'working' })
    ask('o1', 'r1')
    expect(lines()).toEqual(['Session o1 asks for approval'])
  })

  it('several sessions stopped by one cause are each listed and in the header, with one desktop notification; errors notify one by one', async () => {
    const mock = await working('a', 'b', 'c', 'x', 'y')
    for (const [i, id] of ['a', 'b', 'c'].entries()) stops(id, 10 + i, { reason: 'limit' })
    await settled()
    expect(computeInbox(useStore.getState())).toHaveLength(3)
    expect(lines()).toHaveLength(3)
    expect(mock.notifications.map((n) => n.body)).toEqual(['Session a stopped at its usage limit'])
    fails('x', 20)
    fails('y', 21)
    await vi.waitFor(() => expect(mock.notifications).toHaveLength(3))
  })

  it('a limit is listed and notified as soon as it is said, and its error does not notify again', async () => {
    const mock = await working('l')
    send({ type: 'interruption', sessionId: 'l', interruption: { reason: 'limit', at: 5 } })
    send({ type: 'limit_reached', sessionId: 'l' })
    expect(computeInbox(useStore.getState()).map((it) => it.id)).toEqual(['l'])
    fails('l', 2, "You've hit your session limit")
    await vi.waitFor(() => expect(mock.notifications.map((n) => n.body)).toEqual(['Session l stopped at its usage limit']))
  })

  it('one error is one notification for two windows that count the session apart: the key is the host’s event (#1630)', async () => {
    const mock = await working('w')
    useStore.setState((s) => ({ sessions: { ...s.sessions, w: { ...s.sessions.w!, lastSeq: 40 } } }))
    useStore.getState().dispatchEvent({ type: 'error', sessionId: 'w', seq: 3, error: { code: 'internal', message: 'boom', retryable: false } }, 'e1:3')
    await vi.waitFor(() => expect(mock.notifications).toHaveLength(1))
    expect(claimed.keys).toEqual(['error:w:e1:3'])
  })

  it('an approval answered before its notice was raised stays silent, on the desktop and in the header', async () => {
    const mock = await working('a')
    let release = () => {}
    claimed.hold = new Promise((r) => (release = r))
    ask('a', 'r1')
    send({ type: 'approval_resolved', sessionId: 'a', requestId: 'r1', decision: 'allow' })
    release()
    await settled()
    expect([mock.notifications, mock.alerts]).toEqual([[], []])
    expect(useStore.getState().takeRaised()).toEqual([])
  })

  it('a row on screen when the app is in front is said in the header alone, and the one switch silences the desktop', async () => {
    const mock = await working('a', 'b')
    useStore.setState({ appFocused: true })
    ask('a', 'r1')
    useStore.setState((s) => ({ appFocused: false, prefs: { ...s.prefs, notifyPolicy: { ...notifyPolicyOf(s.prefs), approval: false } } }))
    ask('b', 'r2')
    await settled()
    expect(lines()).toHaveLength(2)
    expect(mock.notifications).toEqual([])
  })
})

describe('a program’s request notifies as an approval does (#3650)', () => {
  it('once for each that arrives, in words of our own, and not in the header, which has no row for it', async () => {
    const mock = await working()
    const request = { title: 'Question from Centralu', body: 'A program on this computer asks for approval' }
    mock.raiseHostRequest('Delete "secret plans"?', { client: '"a program"' })
    await vi.waitFor(() => expect(mock.notifications).toEqual([request]))
    expect(mock.alerts).toEqual([{ kind: 'approval', sound: true }])
    expect(lines()).toEqual([])
    mock.raiseHostRequest('Delete another?')
    await vi.waitFor(() => expect(mock.notifications).toEqual([request, request]))
    await useStore.getState().refreshHostRequests()
    await settled()
    expect(claimed.keys).toHaveLength(2)
  })

  it('raises nothing in front of the person, with the switch off, or for one answered or gone while the claim was asked', async () => {
    const mock = await working()
    const waits = (approval: boolean) => useStore.setState((s) => ({ prefs: { ...s.prefs, notifyPolicy: { ...notifyPolicyOf(s.prefs), approval } } }))
    useStore.setState({ appFocused: true })
    mock.raiseHostRequest('In front?')
    useStore.setState({ appFocused: false })
    waits(false)
    mock.raiseHostRequest('Switched off?')
    expect(claimed.keys).toEqual([])
    waits(true)
    let release = () => {}
    claimed.hold = new Promise((r) => (release = r))
    const answered = mock.raiseHostRequest('Answered?')
    const gone = mock.raiseHostRequest('Gone?')
    await useStore.getState().answerHostRequest(answered, 'deny')
    mock.withdrawHostRequest(gone)
    release()
    await settled()
    expect(claimed.keys).toEqual([`request:${answered}`, `request:${gone}`])
    expect([mock.notifications, mock.alerts]).toEqual([[], []])
  })
})

describe('rows already there raise nothing (owner, 2026-12-22)', () => {
  const waitingHost = async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('a', sessionInfo('a', { state: 'waiting_approval', pendingApproval: { requestId: 'r1', detail: { kind: 'command', command: 'make', cwd: '/' } } }))
    mock.heldSessions.set('e', sessionInfo('e', { state: 'error', lastError: 'the API key is not valid' }))
    mock.mcpProposalList.push({ name: 'playwright', command: 'npx', args: [] })
    useStore.setState({ appFocused: false })
    await useStore.getState().attach(mock)
    await vi.waitFor(() => expect(computeInbox(useStore.getState())).toHaveLength(3))
    return mock
  }

  it('on a load, which lists the error with its text', async () => {
    const mock = await waitingHost()
    await settled()
    expect(computeInbox(useStore.getState()).find((i) => i.id === 'e')?.lastError).toBe('the API key is not valid')
    expect([lines(), mock.notifications, claimed.keys]).toEqual([[], [], []])
  })

  it('on a reconnect, which raises the proposal made meanwhile', async () => {
    const mock = await waitingHost()
    mock.setConnectionState('disconnected')
    mock.mcpProposalList.push({ name: 'github', command: 'npx', args: [] })
    mock.setConnectionState('connected')
    ask('a', 'r1')
    await vi.waitFor(() => expect(mock.notifications).toEqual([{ title: 'Question from Centralu', body: 'The assistant wants to install the MCP server github' }]))
  })

  it('a new app raises a line when its project gains it, not when the window opens with it', async () => {
    const mock = new MockPlatform()
    const project = await trustedProject(mock, '/tmp/apps')
    mock.externalAppList.push(appInfo('notes', { projectId: project.id }))
    useStore.setState({ appFocused: false })
    await useStore.getState().attach(mock)
    await useStore.getState().refreshExternalApps()
    expect(lines()).toEqual([])
    mock.externalAppList.push(appInfo('board', { projectId: project.id, uses: { hooks: { compact: 'on_compact' } } }))
    await useStore.getState().refreshExternalApps()
    expect(lines()).toEqual(['App board is a new mini app. Can add text when a conversation is compacted'])
    await vi.waitFor(() => expect(mock.notifications).toHaveLength(1))

    mock.externalAppList.push(appInfo('timer', { projectId: project.id }))
    await useStore.getState().attach(mock)
    await useStore.getState().refreshExternalApps()
    expect(computeInbox(useStore.getState()).map((i) => i.name)).toContain('App timer')
    await settled()
    expect(mock.notifications).toHaveLength(1)
  })
})

describe('a turn that ended on screen (#1451)', () => {
  it('blows the gust once, and not for a turn Centralu spent compacting', async () => {
    await working('g')
    useStore.setState({ appFocused: true, view: 'focus', focusedSessionId: 'g', completion: null })
    send({ type: 'turn_complete', sessionId: 'g', turn: { compaction: true } })
    expect(useStore.getState().completion).toBeNull()
    send({ type: 'turn_complete', sessionId: 'g' })
    expect(useStore.getState().completion).toMatchObject({ sessionId: 'g' })
  })
})
