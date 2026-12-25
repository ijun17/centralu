import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoredMessage } from '@cc/protocol'
import { MockPlatform } from '@cc/platform/mock'
import { HISTORY_PAGE } from './historyPages.js'
import { PAGE_OVERLAP } from './missedRows.js'
import { useStore, type ChatItem } from './store.js'
import { resetStore, sessionInfo } from './store.test-helpers.js'

beforeEach(resetStore)

const ID = 'cut'
const s = () => useStore.getState()
const at = (seq: number) => s().chat[ID]!.find((it) => it.storedSeq === seq)
const said = (seq: number): StoredMessage => ({ sessionId: ID, seq, role: 'user', kind: 'text', payload: { text: `line ${seq}` }, ts: seq })
const reply = (seq: number, text: string): StoredMessage => ({ sessionId: ID, seq, role: 'assistant', kind: 'text', payload: { text }, ts: seq })
const call = (seq: number, callId: string): StoredMessage => ({ sessionId: ID, seq, role: 'system', kind: 'tool_call', payload: { callId, summary: { tool: 'Bash', title: callId } }, ts: seq })
const result = (seq: number, callId: string): StoredMessage => ({ sessionId: ID, seq, role: 'system', kind: 'tool_result', payload: { callId, ok: false, summary: 'exit 1' }, ts: seq })
const FAILED = { ok: false, result: 'exit 1' }
const joined = (it: ChatItem | undefined) => (it?.kind === 'tool' ? { ok: it.ok, result: it.result } : it?.kind)

const rows = (last: number, ...special: StoredMessage[]) => {
  const by = new Map(special.map((m) => [m.seq, m]))
  return Array.from({ length: last }, (_, i) => by.get(i + 1) ?? said(i + 1))
}

async function opened(stored: StoredMessage[]) {
  const mock = new MockPlatform()
  mock.heldSessions.set(ID, sessionInfo(ID, { live: false }))
  mock.heldMessages.set(ID, stored)
  await s().attach(mock)
  s().focusSession(ID)
  await s().loadHistory(ID)
  s().setStickToBottom(ID, false)
  return mock
}
async function missed(mock: MockPlatform, stored: StoredMessage[]) {
  mock.heldMessages.set(ID, stored)
  mock.emit({ type: 'history_synced', sessionId: ID, added: 1 })
  await s().loadHistory(ID)
}
async function fill(edge: 'before' | 'after') {
  for (let i = 0; i < 10 && s().history[ID]!.gap; i++) await s().loadOlder(ID, edge)
  expect(s().history[ID]!.gap).toBeUndefined()
}

describe('#3168: a call and its result on two pages', () => {
  it('control: on one page the call has its result', async () => {
    await opened(rows(150, call(100, 'c'), result(101, 'c')))
    expect(joined(at(100))).toEqual(FAILED)
  })
  it('the newer page begins with the result, the older one ends with the call', async () => {
    await opened(rows(200, call(100, 'c'), result(101, 'c')))
    await s().loadOlder(ID)
    expect(joined(at(100))).toEqual(FAILED)
  })
  it.each([1, PAGE_OVERLAP])('a result %i rows after its call joins it wherever the page is cut between the two', async (apart) => {
    for (let from = 101 - apart; from <= 100; from++) {
      resetStore()
      await opened(rows(200, call(from, 'c'), result(from + apart, 'c')))
      await s().loadOlder(ID)
      expect(joined(at(from)), `call at ${from}`).toEqual(FAILED)
    }
  })
  it.each([1, PAGE_OVERLAP])('a call on hand is completed by a result %i rows later, wherever the loss lies between the two', async (apart) => {
    for (const missedRows of [HISTORY_PAGE, 200]) {
      for (let from = 51 - apart; from <= 50; from++) {
        for (const edge of ['before', 'after'] as const) {
          resetStore()
          const mock = await opened(rows(50, call(from, 'c')))
          await missed(mock, rows(50 + missedRows, call(from, 'c'), result(from + apart, 'c')))
          await fill(edge)
          expect(joined(at(from)), `call at ${from}, ${missedRows} missed, filled from ${edge}`).toEqual(FAILED)
        }
      }
    }
  })
  it('the page below a jump ends with the call, and the newest rows begin with the result', async () => {
    await opened(rows(1000, call(900, 'c'), result(901, 'c')))
    s().goToRow(ID, 800)
    await vi.waitFor(() => expect(s().history[ID]).toMatchObject({ loading: false, oldestSeq: 701 }))
    expect(s().history[ID]!.gap).toBeUndefined()
    expect(joined(at(900))).toEqual(FAILED)
  })
  it('two calls at once, cut between them', async () => {
    await opened(rows(200, call(100, 'c'), call(101, 'd'), result(102, 'c'), result(103, 'd')))
    await s().loadOlder(ID)
    expect([joined(at(100)), joined(at(101))]).toEqual([FAILED, FAILED])
  })
  it.each(['before', 'after'] as const)('the call is the last row on hand before a loss, the result the first missed, filled from %s', async (edge) => {
    const mock = await opened(rows(50, call(50, 'c')))
    await missed(mock, rows(250, call(50, 'c'), result(51, 'c')))
    await fill(edge)
    expect(joined(at(50))).toEqual(FAILED)
  })
  it.each(['before', 'after'] as const)('the call is the last row of the gap, the result the first below it, filled from %s', async (edge) => {
    const mock = await opened(rows(50))
    await missed(mock, rows(250, call(150, 'c'), result(151, 'c')))
    await fill(edge)
    expect(joined(at(150))).toEqual(FAILED)
  })
  it('exactly one page missed: no gap', async () => {
    const mock = await opened(rows(50, call(50, 'c')))
    await missed(mock, rows(150, call(50, 'c'), result(51, 'c')))
    expect(joined(at(50))).toEqual(FAILED)
  })
  it('a call cut off by the window while its result is still on hand, then read back', async () => {
    const mock = await opened(rows(62, call(10, 'c'), call(11, 'd'), result(12, 'c'), result(13, 'd')))
    mock.heldSessions.set('other', sessionInfo('other', { live: false }))
    expect(joined(at(10))).toEqual(FAILED)
    s().setStickToBottom(ID, true)
    useStore.setState((st) => ({ sessions: { ...st.sessions, other: { ...st.sessions[ID]!, id: 'other' } } }))
    s().focusSession('other')
    expect(s().history[ID]!.oldestSeq).toBe(11)
    await s().loadOlder(ID)
    expect(joined(at(10))).toEqual(FAILED)
  })
  it('control: a call that still runs has no result', async () => {
    await opened(rows(200, call(100, 'c')))
    await s().loadOlder(ID)
    expect(joined(at(100))).toEqual({ ok: undefined, result: undefined })
  })
})

describe('#3178: a reply half received when the connection dropped', () => {
  const WHOLE = 'The whole reply, start to end'
  const half = (seq: number) => ({ type: 'message_delta', sessionId: ID, role: 'assistant', seq, text: 'The whole' }) as const
  it.each([
    { what: 'a page and more missed, filled from before', last: 250, edge: 'before' },
    { what: 'a page and more missed, filled from after', last: 250, edge: 'after' },
    { what: 'exactly one page missed', last: 151, edge: null },
    { what: 'control: less than a page missed', last: 120, edge: null },
  ] as const)('$what', async ({ last, edge }) => {
    const mock = await opened(rows(50))
    mock.emit(half(51))
    const { seq: key } = at(51)!
    expect(at(51)).toMatchObject({ text: 'The whole' })
    await missed(mock, rows(last, reply(51, WHOLE)))
    if (edge) await fill(edge)
    expect(at(51)).toMatchObject({ text: WHOLE, seq: key })
  })
  it('tools set the reply aside before the loss, so it is not the newest row on hand', async () => {
    const mock = await opened(rows(50))
    mock.emit(half(51))
    for (const seq of [52, 53]) mock.emit({ type: 'tool_call', sessionId: ID, seq, callId: `t${seq}`, summary: { tool: 'Bash', title: 't', paths: [] } })
    await missed(mock, rows(250, reply(51, WHOLE), call(52, 't52'), call(53, 't53')))
    await fill('after')
    expect(at(51)).toMatchObject({ text: WHOLE })
  })
  it('a reply that has gone on past the stored one keeps what it has', async () => {
    const mock = await opened(rows(50))
    mock.emit({ type: 'message_delta', sessionId: ID, role: 'assistant', seq: 51, text: `${WHOLE}, and on` })
    const before = at(51)
    await missed(mock, rows(250, reply(51, WHOLE)))
    await fill('after')
    expect(at(51)).toBe(before)
  })
})

describe('what a wider read does not change', () => {
  it('a call that still runs keeps the output the window got live', async () => {
    const mock = await opened(rows(50))
    mock.emit({ type: 'tool_call', sessionId: ID, seq: 51, callId: 'c', summary: { tool: 'Bash', title: 'c', paths: [] } })
    const { seq: key } = at(51)!
    useStore.setState((st) => ({ chat: { ...st.chat, [ID]: st.chat[ID]!.map((it) => (it.storedSeq === 51 && it.kind === 'tool' ? { ...it, live: 'half way' } : it)) } }))
    await missed(mock, rows(250, call(51, 'c')))
    await fill('after')
    expect(at(51)).toMatchObject({ seq: key, live: 'half way' })
    expect(joined(at(51))).toEqual({ ok: undefined, result: undefined })
  })
  it('the pages above end with the first row, each asked for once, whatever the count', async () => {
    for (const last of [1, 99, 100, 101, 119, 120, 121, 199, 200, 201, 220, 221, 240, 300, 301]) {
      resetStore()
      await opened(rows(last))
      let pages = 1
      for (; pages < 9 && s().history[ID]!.more; pages++) await s().loadOlder(ID)
      expect(pages, `${last} rows`).toBe(Math.ceil(last / HISTORY_PAGE))
      expect(s().chat[ID]!.map((it) => it.storedSeq)).toEqual(rows(last).map((m) => m.seq))
    }
  })
  it.each([[150, 149, 50], [110, 109, 10], [300, 150, 51]])('of %i rows, a jump to %i holds its rows from %i on, where the pages above go on', async (last, to, from) => {
    const mock = await opened([])
    mock.heldMessages.set(ID, rows(last))
    useStore.setState({ chat: {}, history: {} })
    s().goToRow(ID, to)
    await vi.waitFor(() => expect(s().history[ID]).toMatchObject({ loading: false, oldestSeq: from, more: true }))
    expect(s().chat[ID]!.map((it) => it.storedSeq)).toEqual(rows(last).map((m) => m.seq).filter((seq) => seq >= from))
  })
  it('a gap whose rows were deleted closes', async () => {
    for (const edge of ['before', 'after'] as const) {
      resetStore()
      const mock = await opened(rows(50))
      await missed(mock, rows(350))
      expect(s().history[ID]!.gap).toBeDefined()
      mock.heldMessages.set(ID, rows(350).filter((m) => m.seq <= 50 || m.seq > 250))
      await fill(edge)
    }
  })
})
