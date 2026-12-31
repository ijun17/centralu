import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MailItem, NormalizedEvent, StoredMessage } from '@cc/protocol'
import { MockPlatform } from '@cc/platform/mock'
import { GAP_ROW, missingAt, withGapRow } from './historyGap.js'
import { useStore } from './store.js'
import { line, readAll, resetStore, sessionInfo, windowOf } from './store.test-helpers.js'

const ID = 'box.held'
const s = () => useStore.getState()
const held = () => s().held[ID]
const said = (seq: number): StoredMessage => ({ sessionId: ID, seq, role: 'user', kind: 'text', payload: { text: `line ${seq}` }, ts: seq })
const lines = (last: number) => Array.from({ length: last }, (_, i) => said(i + 1))
const texts = (from: number, to: number) => lines(to).slice(from - 1).map((m) => (m.payload as { text: string }).text)
const hears = (...events: object[]) => {
  for (const e of events) s().dispatchEvent({ sessionId: ID, ...e } as NormalizedEvent)
}
const says = (from: number, to = from) => hears(...lines(to).slice(from - 1).map(({ seq }) => ({ type: 'user_message', seq, text: `line ${seq}` })))
const calls = (seq: number, callId: string) => hears({ type: 'tool_call', seq, callId, summary: { tool: 'Read', title: callId, paths: [] } })
const answers = (seq: number, callId: string) => hears({ type: 'tool_result', seq, callId, ok: true, summary: 'done' })

beforeEach(resetStore)
afterEach(() => void vi.restoreAllMocks())

async function stored(rows: StoredMessage[], ...others: string[]) {
  const mock = new MockPlatform()
  const machine = await mock.machines.add({ name: 'Box', sshTarget: 'me@box' })
  for (const id of [ID, ...others]) mock.heldSessions.set(id, sessionInfo(id, { machine: machine.id, live: false }))
  mock.heldMessages.set(ID, rows)
  await s().attach(mock)
  const real = mock.messages.load.bind(mock.messages)
  const load = vi.spyOn(mock.messages, 'load')
  const holdNext = () => {
    let land!: () => void
    const landing = new Promise<void>((r) => (land = r))
    load.mockImplementationOnce(async (p) => {
      const page = await real(p)
      await landing
      return page
    })
    return land
  }
  return { mock, machine, load, holdNext }
}

async function opened(rows: StoredMessage[], ...others: string[]) {
  const w = await stored(rows, ...others)
  s().focusSession(ID)
  await s().loadHistory(ID)
  s().setStickToBottom(ID, false)
  w.load.mockClear()
  return w
}

describe('what the window holds is counted from the numbers of the events (#3329)', () => {
  it('a tool result between two texts is no hole, also when its call is not on hand', async () => {
    await opened(lines(10))
    calls(11, 'c')
    answers(12, 'c')
    says(13)
    answers(14, 'cut long ago')
    says(15)
    expect(held()).toEqual([{ from: 1, to: 15 }])
    expect(missingAt(s(), ID, 'gap')).toBeUndefined()
  })

  it('every kind of event that has a row counts, also one that draws nothing', async () => {
    await opened(lines(1))
    const numbered = [
      { type: 'user_message', text: 'x' },
      { type: 'message_delta', role: 'assistant', text: 'x' },
      { type: 'reasoning_delta', text: 'x' },
      { type: 'tool_call', callId: 'c', summary: { tool: 'Read', title: 'c', paths: [] } },
      { type: 'miniapp_view', callId: 'c', appId: 'a', projectId: null, tool: 't', phase: 'open' },
      { type: 'miniapp_view', callId: 'c', appId: 'a', projectId: null, tool: 't', phase: 'rejected', reason: 'x' },
      { type: 'tool_result', callId: 'c', ok: true, summary: 'x' },
      { type: 'approval_request', requestId: 'r', detail: { kind: 'command', command: 'x' } },
      { type: 'approval_resolved', requestId: 'r', decision: 'allow' },
      { type: 'message_image', mime: 'image/png', data: '' },
      { type: 'compaction' },
      { type: 'conversation_reset' },
      { type: 'notice', level: 'info', text: 'x' },
      { type: 'error', error: { code: 'internal', message: 'x', retryable: false } },
      { type: 'handoff', from: 'x' },
    ]
    for (const [i, e] of numbered.entries()) {
      hears({ ...e, seq: i + 2 })
      expect(held(), e.type).toEqual([{ from: 1, to: i + 2 }])
    }
  })

  it.each(['message_delta', 'reasoning_delta'])('a late piece (%s) of a reply that was missed claims no row and is not drawn: it completes the row once a page brings it', async (type) => {
    const { mock } = await opened(lines(10))
    const reply: StoredMessage = { ...said(150), role: 'assistant', kind: type === 'message_delta' ? 'text' : 'reasoning', payload: { text: 'one ' } }
    mock.heldMessages.set(ID, lines(300).map((m) => (m.seq === 150 ? reply : m)))
    answers(301, 'missed')
    hears({ type, role: 'assistant', seq: 150, text: 'two ', storedTextLength: 8 })
    expect(held()).toEqual([{ from: 1, to: 10 }, { from: 301, to: 301 }])
    expect(s().chat[ID]!.map(line)).toEqual(texts(1, 10))
    for (let i = 0; i < 3; i++) await s().loadOlder(ID, 'before')
    expect(s().chat[ID]!.map(line)).toEqual([...texts(1, 149), 'one two ', ...texts(151, 300)])
  })

  it('a late piece of a reply above the gap still grows it', async () => {
    await opened(lines(10))
    hears({ type: 'message_delta', role: 'assistant', seq: 11, text: 'one ', storedTextLength: 4 })
    calls(12, 'c')
    says(300)
    const before = s().held
    hears({ type: 'message_delta', role: 'assistant', seq: 11, text: 'two ', storedTextLength: 8 })
    expect(s().held).toBe(before)
    expect(s().chat[ID]!.map(line)).toEqual([...texts(1, 10), 'one two ', 'c', 'line 300'])
  })

  it('a row told after a later one is drawn in its place, as an older computer tells a crash after the card it closed', async () => {
    await opened(lines(10))
    hears({ type: 'approval_request', seq: 11, requestId: 'r', detail: { kind: 'command', command: 'x' } })
    hears({ type: 'approval_resolved', seq: 13, requestId: 'r', decision: 'deny' }, { type: 'error', seq: 12, error: { code: 'internal', message: 'crashed', retryable: false } })
    expect(s().chat[ID]!.slice(10)).toMatchObject([{ kind: 'approval', decision: 'deny' }, { kind: 'mark', text: 'crashed' }])
    says(15)
    says(14)
    expect(s().chat[ID]!.slice(12).map(line)).toEqual(texts(14, 15))
    expect(held()).toEqual([{ from: 1, to: 15 }])
  })

  it('an empty conversation holds no row: what was missed in it is above the first row heard', async () => {
    const { mock } = await opened([])
    mock.heldMessages.set(ID, lines(150))
    says(151)
    expect(held()).toEqual([{ from: 151, to: 151 }])
    expect(windowOf(ID)).toMatchObject({ more: true, gap: undefined })
  })

  it('the line stands above the rows also when nothing of what is held above the hole is drawn', async () => {
    const { mock } = await opened([])
    answers(1, 'none')
    mock.heldMessages.set(ID, lines(60))
    says(61)
    expect(windowOf(ID)).toMatchObject({ more: false, gap: { after: 1, before: 61 } })
    expect(withGapRow(s().chat[ID]!, windowOf(ID).gap)[0]).toBe(GAP_ROW)
  })

  it('a message found by its id in a hole is not drawn there: the page that fills the hole brings it', async () => {
    const { mock } = await opened(lines(10))
    let id = ''
    mock.agents.send = async (p) => {
      id = p.id!
      throw Object.assign(new Error('lost'), { code: 'connection_lost' })
    }
    mock.agents.sent = async () => ({ seq: 11 })
    await s().send(ID, 'line 11')
    mock.heldMessages.set(ID, lines(300).map((m) => (m.seq === 11 ? { ...m, payload: { text: 'line 11', inputId: id } } : m)))
    mock.setConnectionState('resync_required')
    await vi.waitFor(() => expect(s().chat[ID]!.map(line)).toEqual([...texts(1, 10), ...texts(201, 300)]))
    expect(await readAll(ID)).toEqual(texts(1, 300))
  })

  it.each([['all of them', 40], ['more than are kept for it', 2_100]])('events heard before their session is known count once it is: %s', async (_what, last) => {
    const mock = new MockPlatform()
    await s().attach(mock)
    says(1, last)
    hears({ type: 'session_created', session: sessionInfo(ID) })
    const drawn = s().chat[ID]!.map((it) => it.storedSeq)
    expect(held()).toEqual([{ from: drawn[0], to: last }])
    mock.heldSessions.set(ID, sessionInfo(ID))
    mock.heldMessages.set(ID, lines(last))
    s().focusSession(ID)
    expect(await readAll(ID)).toEqual(texts(1, last))
  })

  it('live rows of a conversation never opened start no line and no load until it is opened', async () => {
    const { load } = await stored(lines(300))
    says(301)
    expect(held()).toEqual([{ from: 301, to: 301 }])
    expect([missingAt(s(), ID, 'top'), missingAt(s(), ID, 'gap')]).toEqual([undefined, undefined])
    s().keepFilled(ID, 'top', () => s().loadOlder(ID))()
    await s().loadOlder(ID)
    expect(load).not.toHaveBeenCalled()
    s().focusSession(ID)
    await s().loadHistory(ID)
    expect(windowOf(ID)).toMatchObject({ oldestSeq: 201, more: true, gap: undefined })
  })

  it('a first page that ends before the rows on hand is let go, and scrolling up brings its rows', async () => {
    const { mock, holdNext } = await stored(lines(100))
    const land = holdNext()
    s().focusSession(ID)
    const opening = s().loadHistory(ID)
    says(101, 260)
    mock.heldMessages.set(ID, lines(260))
    land()
    await opening
    expect(windowOf(ID)).toMatchObject({ more: true, gap: undefined, loading: false })
    expect(held()![0]!.from).toBeGreaterThan(101)
    expect(await readAll(ID)).toEqual(texts(1, 260))
  })
})

describe('a page that lands late (#3329)', () => {
  async function olderPageOut() {
    const w = await opened(lines(400), 'box.other')
    const land = w.holdNext()
    const older = s().loadOlder(ID)
    return { ...w, land: async () => (land(), older) }
  }

  it('is let go when the person has left and it touches nothing on hand', async () => {
    const { land } = await olderPageOut()
    s().focusSession('box.other')
    await land()
    expect(held()).toEqual([{ from: 351, to: 400 }])
    expect(windowOf(ID)).toMatchObject({ more: true, gap: undefined, loading: false })
  })

  it('brings nothing back of a session that is gone', async () => {
    const { land } = await olderPageOut()
    hears({ type: 'session_deleted' })
    await land()
    for (const all of [s().chat, s().held, s().history]) expect(all).not.toHaveProperty(ID)
  })

  it('leaves another load that is on its way marked as such', async () => {
    const { land, holdNext } = await olderPageOut()
    const jumpLands = holdNext()
    s().goToRow(ID, 50)
    await land()
    expect(windowOf(ID)).toMatchObject({ oldestSeq: 201, loading: true })
    await s().loadHistory(ID, { rowsChanged: true })
    expect(windowOf(ID).loading).toBe(true)
    jumpLands()
    await vi.waitFor(() => expect(held()).toEqual([{ from: 1, to: 150 }, { from: 201, to: 400 }]))
    expect(windowOf(ID).loading).toBe(false)
  })

  it('claims no row beyond the hole it was asked for', async () => {
    const { holdNext } = await opened(lines(50))
    says(101, 105)
    const land = holdNext()
    const filling = s().loadOlder(ID, 'after')
    says(121)
    land()
    await filling
    expect(held()).toEqual([{ from: 1, to: 105 }, { from: 121, to: 121 }])
  })
})

describe('what is read after a loss (#3329)', () => {
  it.each([
    ['one jump', [500], false],
    ['a second jump further down', [500, 750], false],
    ['a second jump further up', [500, 250], false],
    ['a second loss', [500], true],
  ])('the page that lands after a jump takes nothing away above the row jumped to: %s', async (_what, targets, again) => {
    const { mock, holdNext } = await opened(lines(100))
    mock.heldMessages.set(ID, lines(1_000))
    let land = holdNext()
    mock.setConnectionState('resync_required')
    for (const seq of targets) {
      s().goToRow(ID, seq)
      await vi.waitFor(() => expect(s().chat[ID]!.map(line)).toContain(`line ${seq}`))
    }
    if (again) {
      land()
      land = holdNext()
      mock.setConnectionState('resync_required')
    }
    const above = () => s().chat[ID]!.map(line).slice(0, s().chat[ID]!.findIndex((it) => it.storedSeq === targets.at(-1)) + 1)
    const before = above()
    land()
    await vi.waitFor(() => expect(s().chat[ID]!.map(line)).toContain('line 1000'))
    expect(above()).toEqual(before)
    expect(await readAll(ID)).toEqual(texts(1, 1_000))
  })

  const nearTheGap = () => s().keepFilled(ID, 'gap', () => s().loadOlder(ID, 'before'))
  const idle = () => new Promise((r) => setTimeout(r, 0))

  it.each([
    ['the connection', (w: Awaited<ReturnType<typeof stored>>) => w.mock.setConnectionState('resync_required')],
    ['a linked computer', (w: Awaited<ReturnType<typeof stored>>) => w.mock.emit({ type: 'machine_resync', machineId: w.machine.id })],
  ])('the newest page is asked for at once when %s lost rows, and the gap near the view only when that page left one', async (_what, loses) => {
    for (const missed of [50, 150]) {
      resetStore()
      const w = await opened(lines(100))
      w.mock.heldMessages.set(ID, lines(100 + missed))
      const land = w.holdNext()
      loses(w)
      says(101 + missed)
      expect(windowOf(ID).gap).toEqual({ after: 100, before: 101 + missed })
      const leave = nearTheGap()
      await idle()
      const reads = () => w.load.mock.calls.filter(([p]) => p.sessionId === ID)
      expect(reads().map(([p]) => p.beforeSeq)).toEqual(reads().map(() => undefined))
      land()
      await vi.waitFor(() => expect(windowOf(ID).gap).toBeUndefined())
      expect(reads().filter(([p]) => p.beforeSeq !== undefined)).toHaveLength(missed > 100 ? 1 : 0)
      expect(s().chat[ID]!.map(line)).toEqual(texts(1, 101 + missed))
      leave()
    }
  })

  it('a conversation whose first page waits for its mail while its computer is away and back is read again', async () => {
    const mail = { ...said(100), role: 'system' as const, kind: 'marker' as const, payload: { type: 'notice', level: 'info', from: 'Centralu', label: 'mail', text: '1 message', mail: [{ messageId: 'm_1' }] } }
    const { mock, machine } = await stored([...lines(99), mail])
    const waits: (() => void)[] = []
    mock.mail.peek = () => new Promise((resolve) => waits.push(() => resolve({ mail: { id: 'm_1', body: 'Which branch?' } as MailItem })))
    void s().loadHistory(ID)
    await vi.waitFor(() => expect(waits).toHaveLength(1))
    mock.emit({ type: 'machine_status', machine: { ...machine, status: 'unreachable', reach: { reachable: false } } })
    mock.heldMessages.set(ID, [...lines(99), mail, ...lines(180).slice(100)])
    mock.emit({ type: 'machine_status', machine })
    mock.emit({ type: 'machine_resync', machineId: machine.id })
    await vi.waitFor(() => expect(waits).toHaveLength(2))
    for (const answer of waits) answer()
    await vi.waitFor(() => expect(held()).toEqual([{ from: 81, to: 180 }]))
  })

  it('a conversation deleted during the loss is asked for once: no message, no row comes back', async () => {
    const { mock, load } = await opened(lines(20))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      mock.heldSessions.delete(ID)
      load.mockRejectedValue(new Error(`No session ${ID}`))
      mock.setConnectionState('resync_required')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(load).toHaveBeenCalledTimes(1)
      expect(s().toast).toBeNull()
      expect(s().filling).toEqual({})
      for (const all of [s().chat, s().held, s().history]) expect(all).not.toHaveProperty(ID)
    } finally {
      vi.useRealTimers()
    }
  })

  it('each conversation on hand is read again, and no other', async () => {
    const { mock, load } = await opened(lines(20), 'box.second', 'box.third', 'box.never')
    for (const id of ['box.second', 'box.third']) {
      mock.heldMessages.set(id, [{ ...said(1), sessionId: id }])
      await s().loadHistory(id)
    }
    load.mockClear()
    mock.emit({ type: 'machine_resync', machineId: s().sessions[ID]!.machine! })
    await idle()
    expect(load.mock.calls.map(([p]) => p.sessionId).sort()).toEqual([ID, 'box.second', 'box.third'].sort())
  })
})
