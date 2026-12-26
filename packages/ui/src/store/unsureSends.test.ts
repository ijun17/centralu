import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MockPlatform } from '@cc/platform/mock'
import { useStore } from './store.js'
import { nextChatKey, settledAt, type ChatItem } from './transcript.js'
import { resetStore, sessionInfo } from './store.test-helpers.js'

beforeEach(resetStore)

const lost = () => Object.assign(new Error('Connection lost'), { code: 'connection_lost' })
const linkSaid = (reason: string) => Object.assign(new Error('The machine did not answer'), { code: 'internal', data: { reason } })
const outOfTime = () => Object.assign(new Error('RPC timed out: agents.send'), { code: 'timeout', sent: true })

const mine = (id: string) => (useStore.getState().chat[id] ?? []).flatMap((i) => (i.kind === 'user' ? [{ text: i.text, pending: !!i.pending, storedSeq: i.storedSeq }] : []))
const draft = (id: string) => useStore.getState().drafts[id]?.text ?? ''
const settled = (id: string) => vi.waitFor(() => expect(mine(id).filter((m) => m.pending)).toEqual([]))

async function attached(id: string) {
  const mock = new MockPlatform()
  mock.heldSessions.set(id, sessionInfo(id))
  await useStore.getState().attach(mock)
  return mock
}

function unheard(mock: MockPlatform, error: () => Error) {
  const real = mock.agents.send.bind(mock.agents)
  let arrives = true
  const send = vi.spyOn(mock.agents, 'send').mockImplementation(async (p) => {
    if (arrives) {
      const { dispatchEvent } = useStore.getState()
      useStore.setState({ dispatchEvent: () => {} })
      await real(p)
      useStore.setState({ dispatchEvent })
    }
    throw error()
  })
  return { send, arrive: (yes: boolean) => (arrives = yes) }
}

const reconnect = (mock: MockPlatform) => {
  mock.setConnectionState('disconnected')
  mock.setConnectionState('connected')
}

const storeLate = (mock: MockPlatform, sessionId: string, inputId: string | undefined) =>
  mock.heldMessages.set(sessionId, [{ sessionId, seq: 1, role: 'user', kind: 'text', payload: { text: 'WORDS', inputId }, ts: 1 }])

const replies = (mock: MockPlatform, sessionId: string, n: number) => {
  const held = mock.heldMessages.get(sessionId) ?? []
  const from = held.length
  mock.heldMessages.set(sessionId, [...held, ...Array.from({ length: n }, (_, i) => ({ sessionId, seq: from + i + 1, role: 'assistant' as const, kind: 'text' as const, payload: { text: `reply ${i}` }, ts: from + i + 1 }))])
}

describe('a message whose fate is not known, on a host that knows its id (#3309)', () => {
  it.each([
    { first: true, second: false },
    { first: false, second: true },
  ])('of two equal messages the host has one (first: $first), further back than a page: that one stands, the other comes back', async ({ first, second }) => {
    const id = `equal-${first}`
    const mock = await attached(id)
    const line = unheard(mock, lost)
    line.arrive(first)
    await useStore.getState().send(id, 'SAME')
    line.arrive(second)
    await useStore.getState().send(id, 'SAME')
    const [one, two] = line.send.mock.calls.map(([p]) => p.id)
    expect(one).not.toBe(two)
    expect(mock.heldMessages.get(id)).toMatchObject([{ payload: { text: 'SAME', inputId: first ? one : two } }])
    replies(mock, id, 130)
    reconnect(mock)
    await settled(id)
    await vi.waitFor(() => expect(draft(id)).toBe('SAME'))
    expect(line.send).toHaveBeenCalledTimes(2)
  })

  it('an equal message another window sent since is not taken for the one that was lost', async () => {
    const mock = await attached('other')
    const line = unheard(mock, lost)
    line.arrive(false)
    await useStore.getState().send('other', 'yes')
    mock.emit({ type: 'user_message', sessionId: 'other', seq: 1, text: 'yes', inputId: 'of-another-window' })
    expect(mine('other')).toMatchObject([{ pending: true }, { pending: false, storedSeq: 1 }])
    reconnect(mock)
    await vi.waitFor(() => expect(draft('other')).toBe('yes'))
    expect(mine('other')).toEqual([{ text: 'yes', pending: false, storedSeq: 1 }])
  })

  it.each([
    ['arrived', true],
    ['was lost', false],
  ])('a send that got no answer in time stays on screen and says so, and once the host has settled it, it %s', async (_, arrives) => {
    const id = `slow-${arrives}`
    const mock = await attached(id)
    const line = unheard(mock, outOfTime)
    line.arrive(false)
    const sent = mock.agents.sent.bind(mock.agents)
    let answer!: () => void
    vi.spyOn(mock.agents, 'sent').mockImplementation((p) => new Promise((yes) => (answer = () => yes(sent(p)))))
    await useStore.getState().send(id, 'WORDS')
    expect(useStore.getState().toast).toBe('Still sending your message — Centralu is slow to respond')
    expect(mine(id)).toMatchObject([{ text: 'WORDS', pending: true }])
    expect(draft(id)).toBe('')
    await vi.waitFor(() => expect(mock.agents.sent).toHaveBeenCalled())
    if (arrives) storeLate(mock, id, line.send.mock.calls[0]![0].id)
    answer()
    await settled(id)
    expect(draft(id)).toBe(arrives ? '' : 'WORDS')
    expect(mine(id)).toEqual(arrives ? [{ text: 'WORDS', pending: false, storedSeq: 1 }] : [])
    if (!arrives) expect(useStore.getState().toast).toBe('Could not send: RPC timed out: agents.send')
  })

  const refused = () => Object.assign(new Error('Could not resume the conversation'), { code: 'session_not_found' })
  const REST = { state: 'waiting_input', interruption: { reason: 'network' } }

  it.each([
    { what: 'one that got no answer', error: outOfTime, sends: 1 },
    { what: 'two that got no answer', error: outOfTime, sends: 2 },
    { what: 'one the host refused', error: refused, sends: 1 },
  ])('after a failed send ($what) the words are back at once, and the session is as the host lists it, also when the first list fails', async ({ what, error, sends }) => {
    const mock = new MockPlatform()
    mock.heldSessions.set(what, sessionInfo(what, { state: 'waiting_input', interruption: { reason: 'network', at: 1 } }))
    await useStore.getState().attach(mock)
    unheard(mock, error).arrive(false)
    const list = vi.spyOn(mock.sessions, 'list').mockRejectedValueOnce(new Error('no answer'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      for (let i = 0; i < sends; i++) await useStore.getState().send(what, 'WORDS')
      mock.emit({ type: 'session_title', sessionId: what, title: 'renamed', auto: false })
      mock.heldSessions.get(what)!.name = 'renamed'
      await vi.advanceTimersByTimeAsync(0)
      expect(draft(what)).toBe(Array(sends).fill('WORDS').join('\n'))
      expect(useStore.getState().toast).toBe(`Could not send: ${error().message}`)
      expect(useStore.getState().sessions[what]).toMatchObject({ state: 'working', interruption: null })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(list).toHaveBeenCalledTimes(2)
      expect(useStore.getState().sessions[what]).toMatchObject({ ...REST, name: 'renamed' })
      expect(useStore.getState().workingSince[what]).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    { what: 'what the host says', then: 'event' },
    { what: 'a newer send', then: 'send' },
  ])('$what while the list is on its way wins over the older row in it, and no other session comes back with it', async ({ then }) => {
    const mock = new MockPlatform()
    mock.heldSessions.set(then, sessionInfo(then, { state: 'waiting_input', interruption: { reason: 'network', at: 1 } }))
    await useStore.getState().attach(mock)
    const send = vi.spyOn(mock.agents, 'send').mockRejectedValueOnce(refused()).mockImplementation(() => new Promise(() => {}))
    const older = [...structuredClone(await mock.sessions.list()), sessionInfo('deleted meanwhile')]
    let answer!: () => void
    vi.spyOn(mock.sessions, 'list').mockImplementation(() => new Promise((yes) => (answer = () => yes(older))))
    await useStore.getState().send(then, 'WORDS')
    if (then === 'event') mock.emit({ type: 'state_change', sessionId: then, state: 'working' })
    else void useStore.getState().send(then, 'MORE')
    expect(send).toHaveBeenCalledTimes(then === 'event' ? 1 : 2)
    answer()
    await new Promise((r) => setTimeout(r, 0))
    expect(useStore.getState().sessions[then]).toMatchObject(then === 'event' ? { state: 'working' } : { state: 'working', interruption: null })
    expect(Object.keys(useStore.getState().sessions)).toEqual([then])
  })

  it('asks again when the question itself gets no answer in time, and the message stays pending until then', async () => {
    const mock = await attached('again')
    const line = unheard(mock, outOfTime)
    line.arrive(false)
    const sent = mock.agents.sent.bind(mock.agents)
    const ask = vi.spyOn(mock.agents, 'sent').mockRejectedValueOnce(outOfTime()).mockImplementation(sent)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await useStore.getState().send('again', 'WORDS')
      await vi.advanceTimersByTimeAsync(0)
      expect(ask).toHaveBeenCalledTimes(1)
      expect(mine('again')).toMatchObject([{ pending: true }])
      storeLate(mock, 'again', line.send.mock.calls[0]![0].id)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(ask).toHaveBeenCalledTimes(2)
      expect(mine('again')).toMatchObject([{ pending: false }])
      expect(draft('again')).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a message the host stored between rows that are already on screen is shown between them once it is asked about', async () => {
    const mock = await attached('between')
    const line = unheard(mock, lost)
    line.arrive(false)
    await useStore.getState().send('between', 'WORDS')
    replies(mock, 'between', 3)
    mock.heldMessages.set('between', mock.heldMessages.get('between')!.filter((r) => r.seq !== 2))
    vi.spyOn(mock.agents, 'sent').mockResolvedValue({ seq: 2 })
    reconnect(mock)
    await settled('between')
    expect(useStore.getState().chat.between!.map((i) => i.storedSeq)).toEqual([1, 2, 3])
  })

  it.each(['dropped', 'no_answer'])('a message to a linked computer whose link said %s is asked about at once', async (reason) => {
    const id = `box.${reason}`
    const mock = await attached(id)
    unheard(mock, () => linkSaid(reason))
    await useStore.getState().send(id, 'FAR')
    await settled(id)
    expect(mine(id)).toMatchObject([{ text: 'FAR', storedSeq: 1 }])
    expect(draft(id)).toBe('')
  })
})

describe('settledAt: where a settled message stands', () => {
  const row = (storedSeq?: number): ChatItem => ({ kind: 'user', seq: nextChatKey(), text: '', ...(storedSeq === undefined ? { pending: true } : { storedSeq }) })
  it.each([
    { what: 'stays above one that still waits', rows: [1, null, null], index: 1, seq: 2, shown: [1, 2, null] },
    { what: 'goes below the rows stored before it', rows: [null, 1, 2, null], index: 0, seq: 3, shown: [1, 2, 3, null] },
    { what: 'goes above the rows stored after it', rows: [1, 3, 4, null], index: 3, seq: 2, shown: [1, 2, 3, 4] },
    { what: 'goes between', rows: [null, 1, 3], index: 0, seq: 2, shown: [1, 2, 3] },
    { what: 'is the first of all', rows: [null, 5], index: 0, seq: 4, shown: [4, 5] },
  ])('$what', ({ rows, index, seq, shown }) => {
    const items = rows.map((n) => row(n ?? undefined))
    expect(settledAt(items, index, row(seq), seq).map((i) => i.storedSeq ?? null)).toEqual(shown)
  })
})
