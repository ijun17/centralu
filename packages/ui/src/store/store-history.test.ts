import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MailItem, NormalizedEvent } from '@cc/protocol'
import { MockPlatform } from '@cc/platform/mock'
import { inlineViewsFromHistory, messagesToChat, useStore } from './store.js'
import { RETRY_MS } from './retry.js'
import { delta, line, readAll, resetStore, sessionInfo, trustedProject } from './store.test-helpers.js'

beforeEach(resetStore)

const seqs = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

describe('history cursor', () => {
  const many = (id: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      sessionId: id, seq: i + 1, role: 'user' as const, kind: 'text' as const,
      payload: { text: `line ${i + 1}` }, ts: i + 1,
    }))

  it('leaving a session while shrinking the window also moves the cursor to the trim point', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('h1', sessionInfo('h1'))
    mock.heldSessions.set('h2', sessionInfo('h2'))
    mock.heldMessages.set('h1', many('h1', 120))
    await useStore.getState().attach(mock)

    await useStore.getState().focusSession('h1')
    await vi.waitFor(() => expect(useStore.getState().chat['h1']?.length).toBe(100))

    await useStore.getState().focusSession('h2')

    const chat = useStore.getState().chat['h1']!
    const info = useStore.getState().history['h1']!
    expect(chat.length).toBe(50)
    expect(info.oldestSeq).toBe(chat[0]!.seq)
    expect(info.more).toBe(true)
  })

  it('a message tools set aside past an off-screen trim is no fragment: read back, it is whole, once (#2667)', async () => {
    const s = 'h2667'
    const mock = new MockPlatform()
    mock.heldSessions.set(s, sessionInfo(s))
    await useStore.getState().attach(mock)
    const say = (text: string) => mock.emit({ sessionId: s, type: 'message_delta', role: 'assistant', text, messageId: 'msg_1' })
    say('Running the suite')
    for (let i = 0; i < 101; i++) mock.emit({ sessionId: s, type: 'tool_call', callId: `c${i}`, summary: { tool: 'Bash', title: `step ${i}`, paths: [] } })
    expect(useStore.getState().history[s]?.more).toBe(true)
    expect(useStore.getState().chat[s]!.some((i) => i.kind === 'assistant')).toBe(false)
    say(', then the checks.')
    expect(useStore.getState().chat[s]!.some((i) => i.kind === 'assistant')).toBe(false)
    const said = (await readAll(s)).filter((l) => !l.startsWith('step '))
    expect(said).toEqual(['Running the suite, then the checks.'])
  })

  it('a conversation built only from events still has every stored row exactly once when read back to the end', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('h3', sessionInfo('h3'))
    mock.heldMessages.set('h3', many('h3', 120))
    await useStore.getState().attach(mock)

    mock.emit({ sessionId: 'h3', type: 'message_delta', role: 'assistant', text: 'message that arrived first' } as never)
    await vi.waitFor(() => expect(useStore.getState().chat['h3']).toBeDefined())
    expect(useStore.getState().history['h3']).toBeUndefined()

    await useStore.getState().focusSession('h3')

    expect(await readAll('h3')).toEqual([...Array.from({ length: 120 }, (_, i) => `line ${i + 1}`), 'message that arrived first'])
  })

  it('opens a search hit outside the newest page with context on both sides (#590)', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('h590', sessionInfo('h590', { live: false }))
    mock.heldMessages.set('h590', many('h590', 260))
    await useStore.getState().attach(mock)

    useStore.getState().openSearchHit('h590', 40)

    await vi.waitFor(() => expect(useStore.getState().chat.h590?.some((row) => row.storedSeq === 40)).toBe(true))
    const rows = useStore.getState().chat.h590!
    expect(rows.map((row) => row.storedSeq)).toEqual([...seqs(1, 140), ...seqs(161, 260)])
    expect(useStore.getState().searchTargets.h590).toMatchObject({ seq: 40 })
    expect(mock.resumeCalls).toEqual([])
  })

  it('goes to a row without leaving the screen it is pressed on (#3084)', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('h3084', sessionInfo('h3084', { live: false }))
    mock.heldMessages.set('h3084', many('h3084', 260))
    await useStore.getState().attach(mock)
    useStore.setState({ view: 'grid', focusedSessionId: null })

    useStore.getState().goToRow('h3084', 40)

    await vi.waitFor(() => expect(useStore.getState().chat.h3084?.some((row) => row.storedSeq === 40)).toBe(true))
    expect(useStore.getState().searchTargets.h3084).toMatchObject({ seq: 40 })
    expect(useStore.getState()).toMatchObject({ view: 'grid', focusedSessionId: null })
  })

  it('a jump to a row on hand reads nothing, and one given up on leaves the conversation loading older rows as before (#3084)', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('h3084', sessionInfo('h3084', { live: false }))
    mock.heldMessages.set('h3084', many('h3084', 260))
    await useStore.getState().attach(mock)
    await useStore.getState().loadHistory('h3084')
    const newest = useStore.getState().history.h3084
    expect(newest).toMatchObject({ oldestSeq: 161, more: true, loading: false })
    const load = vi.spyOn(mock.messages, 'load')

    useStore.getState().goToRow('h3084', 200)
    expect(load).not.toHaveBeenCalled()
    expect(useStore.getState().history.h3084).toBe(newest)

    for (const seq of [40, 20]) useStore.getState().goToRow('h3084', seq)
    useStore.getState().clearSearchTarget('h3084', useStore.getState().searchTargets.h3084!.at)
    await vi.waitFor(() => expect(useStore.getState().history.h3084).toEqual(newest))
    await useStore.getState().loadOlder('h3084')
    expect(useStore.getState().chat.h3084?.[0]?.storedSeq).toBe(61)
  })

  it('a jump whose rows cannot be read says so and leaves the conversation as it was (#3084)', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('h3084', sessionInfo('h3084', { live: false }))
    mock.heldMessages.set('h3084', many('h3084', 260))
    await useStore.getState().attach(mock)
    await useStore.getState().loadHistory('h3084')
    const { history, chat } = useStore.getState()
    vi.spyOn(mock.messages, 'load').mockRejectedValue(new Error('link down'))

    useStore.getState().goToRow('h3084', 40)
    await vi.waitFor(() => expect(useStore.getState().toast).toBe('Could not load past conversation: link down'))
    expect(useStore.getState().history.h3084).toEqual(history.h3084)
    expect(useStore.getState().chat.h3084).toBe(chat.h3084)
    expect(useStore.getState().searchTargets).not.toHaveProperty('h3084')
  })
})

describe('the rows missing between a jump and the newest ones (#3125)', () => {
  const ID = 'far'
  const s = () => useStore.getState()
  const held = () => s().chat[ID]!.map((row) => row.storedSeq)
  const cursor = () => s().history[ID]!
  const textRow = (seq: number) => ({ sessionId: ID, seq, role: 'user' as const, kind: 'text' as const, payload: { text: `line ${seq}` }, ts: seq })

  async function far(seqsStored: number[]) {
    const mock = new MockPlatform()
    mock.heldSessions.set(ID, sessionInfo(ID, { live: false }))
    mock.heldSessions.set('other', sessionInfo('other', { live: false }))
    mock.heldMessages.set(ID, seqsStored.map(textRow))
    await s().attach(mock)
    return mock
  }
  async function jump(seq: number) {
    s().openSearchHit(ID, seq)
    await vi.waitFor(() => {
      expect(held()).toContain(seq)
      expect(cursor().loading).toBe(false)
    })
  }

  it.each([['after', [700, 800, 900]], ['before', [801, 701, 601]]] as const)(
    'come in page by page from the edge the person comes from (%s), each once and in place, while live rows arrive',
    async (edge, firstPages) => {
      const mock = await far(seqs(1, 1000))
      await jump(500)
      expect(held()).toEqual([...seqs(401, 600), ...seqs(901, 1000)])
      expect(cursor()).toMatchObject({ oldestSeq: 401, more: true, gap: { after: 600, before: 901 } })

      for (const at of firstPages) {
        const loading = s().loadOlder(ID, edge)
        mock.emit({ sessionId: ID, type: 'message_delta', role: 'assistant', text: 'live', messageId: `m${at}` })
        await loading
        expect(held().filter((n) => n! <= 1000)).toEqual(
          edge === 'after' ? [...seqs(401, at), ...seqs(901, 1000)] : [...seqs(401, 600), ...seqs(at, 1000)],
        )
        expect(cursor().gap).toEqual(at === 900 || at === 601 ? undefined : edge === 'after' ? { after: at, before: 901 } : { after: 600, before: at })
      }
      expect(held().slice(0, 600)).toEqual(seqs(401, 1000))
      expect(held().length).toBeGreaterThan(600)
      await s().loadOlder(ID)
      expect(held().slice(0, 700)).toEqual(seqs(301, 1000))
    },
  )

  it('are asked for once more where numbers have no row, and the line goes when the edges meet', async () => {
    await far([...seqs(1, 300), ...seqs(451, 600)])
    await jump(150)
    expect(cursor().gap).toEqual({ after: 250, before: 501 })
    await s().loadOlder(ID, 'after')
    expect(cursor().gap).toEqual({ after: 350, before: 501 })
    await s().loadOlder(ID, 'before')
    expect(cursor().gap).toBeUndefined()
    expect(held()).toEqual([...seqs(51, 300), ...seqs(451, 600)])
  })

  it('stay missing while older rows come in above them, and while the newest stretch alone is shorter than what a left conversation keeps', async () => {
    await far(seqs(1, 1000))
    await jump(500)
    const gap = cursor().gap
    await s().loadOlder(ID)
    expect(held()).toEqual([...seqs(301, 600), ...seqs(901, 1000)])
    expect(cursor()).toMatchObject({ oldestSeq: 301, gap })
    useStore.setState((st) => ({ chat: { ...st.chat, [ID]: st.chat[ID]!.slice(0, 330) } }))
    s().focusSession('other')
    expect(held()).toEqual([...seqs(581, 600), ...seqs(901, 930)])
    expect(cursor()).toMatchObject({ oldestSeq: 581, more: true, gap })
  })

  it('are none where the target is near the newest rows, and nothing older is offered above the first row', async () => {
    await far(seqs(1, 260))
    await jump(120)
    expect(cursor().gap).toBeUndefined()
    await jump(5)
    expect(held()).toEqual(seqs(1, 260))
    expect(cursor()).toMatchObject({ more: false })
  })

  it.each([
    ['to the same row', 500, [...seqs(401, 600), ...seqs(901, 1000)], { after: 600, before: 901 }],
    ['to a row further back', 50, [...seqs(1, 150), ...seqs(901, 1000)], { after: 150, before: 901 }],
  ])('a second jump %s before the first one has loaded still ends with the newest rows and the line above them', async (_where, second, rows, gap) => {
    await far(seqs(1, 1000))
    s().goToRow(ID, 500)
    s().goToRow(ID, second)
    await vi.waitFor(() => expect(held()).toEqual(rows))
    expect(cursor()).toMatchObject({ loading: false, gap })
  })

  it('a second jump that fails before anything has loaded leaves the conversation to be opened as if there had been none', async () => {
    const mock = await far(seqs(1, 1000))
    const load = vi.spyOn(mock.messages, 'load').mockRejectedValue(new Error('link down'))
    s().goToRow(ID, 500)
    s().goToRow(ID, 50)
    await vi.waitFor(() => expect(s().toast).toBe('Could not load past conversation: link down'))
    expect(s().history).not.toHaveProperty(ID)
    load.mockRestore()
    await s().loadHistory(ID)
    expect(held()).toEqual(seqs(901, 1000))
  })

  it.each(['before', 'after'] as const)('a page from the %s edge that reaches past the rows above the gap leaves those to the top line, so none is out of order', async (edge) => {
    await far([...seqs(1, 600), ...seqs(641, 1000)])
    await jump(500)
    useStore.setState((st) => ({
      chat: { ...st.chat, [ID]: st.chat[ID]!.filter((row) => row.storedSeq! > 580) },
      history: { ...st.history, [ID]: { ...cursor(), oldestSeq: 581 } },
    }))
    for (let i = 0; i < 4 && cursor().gap; i++) await s().loadOlder(ID, edge)
    expect(held()).toEqual([...seqs(581, 600), ...seqs(641, 1000)])
    await s().loadOlder(ID)
    expect(held()).toEqual([...seqs(481, 600), ...seqs(641, 1000)])
  })

  it('a second jump keeps only the newest stretch, and going back to the first target loads it again', async () => {
    await far(seqs(1, 1000))
    await jump(500)
    await jump(50)
    expect(held()).toEqual([...seqs(1, 150), ...seqs(901, 1000)])
    expect(cursor().gap).toEqual({ after: 150, before: 901 })
    await jump(500)
    expect(held()).toEqual([...seqs(401, 600), ...seqs(901, 1000)])
    expect(cursor().gap).toEqual({ after: 600, before: 901 })
  })

  it('a load that fails says so to who asked, and leaves the rows and the gap as they were', async () => {
    const mock = await far(seqs(1, 1000))
    await jump(500)
    const before = { chat: s().chat[ID], cursor: cursor() }
    const load = vi.spyOn(mock.messages, 'load').mockRejectedValueOnce(new Error('link down'))
    await expect(s().loadOlder(ID, 'before')).rejects.toThrow('link down')
    expect({ chat: s().chat[ID], cursor: cursor() }).toEqual(before)
    load.mockRestore()
    await s().loadOlder(ID, 'before')
    expect(cursor()).toMatchObject({ gap: { after: 600, before: 801 } })
  })

  it('are still missing after the newest rows are read again, less what that brought', async () => {
    await far(seqs(1, 1000))
    await jump(500)
    s().focusSession('other')
    await jump(500)
    expect(cursor().gap).toEqual({ after: 600, before: 951 })
    await s().loadHistory(ID, { rowsChanged: true })
    expect(held()).toEqual([...seqs(401, 600), ...seqs(901, 1000)])
    expect(cursor().gap).toEqual({ after: 600, before: 901 })
  })

  async function missedWhileAway(mock: MockPlatform, last: number) {
    s().focusSession(ID)
    s().setStickToBottom(ID, false)
    mock.heldMessages.set(ID, seqs(1, last).map(textRow))
    mock.emit({ type: 'history_synced', sessionId: ID, added: 1 })
    mock.emit({ type: 'user_message', sessionId: ID, seq: last + 1, text: `line ${last + 1}` })
    await s().loadHistory(ID)
    expect(s().missedAfter).toEqual({})
  }

  it('are marked where a reconnect missed more than a page and a row arrives before the newest ones (#3136)', async () => {
    const mock = await far(seqs(1, 100))
    await s().loadHistory(ID)
    await missedWhileAway(mock, 350)
    expect(held()).toEqual([...seqs(1, 100), ...seqs(251, 351)])
    expect(cursor()).toMatchObject({ oldestSeq: 1, gap: { after: 100, before: 251 } })
    for (let i = 0; i < 2; i++) await s().loadOlder(ID, 'before')
    expect(held()).toEqual(seqs(1, 351))
    expect(cursor().gap).toBeUndefined()
  })

  it('are none where the page that is read again meets the rows on hand', async () => {
    const mock = await far(seqs(1, 200))
    await s().loadHistory(ID)
    await s().loadOlder(ID)
    await missedWhileAway(mock, 250)
    expect(held()).toEqual(seqs(1, 251))
    expect(cursor().gap).toBeUndefined()
  })

  it('stay one stretch when a second one opens below them: the rows between the two go, those above keep their place (#3136)', async () => {
    const mock = await far(seqs(1, 1000))
    await jump(500)
    const above = s().chat[ID]!.slice(0, 200)
    await missedWhileAway(mock, 1300)
    expect(held()).toEqual([...seqs(401, 600), ...seqs(1201, 1301)])
    expect(s().chat[ID]!.slice(0, 200).map((row) => row.seq)).toEqual(above.map((row) => row.seq))
    expect(cursor()).toMatchObject({ oldestSeq: 401, more: true, gap: { after: 600, before: 1201 } })
  })

  it('are marked from the first loss on when rows come in between and more are missed before the page is read (#3136)', async () => {
    const mock = await far(seqs(1, 100))
    await s().loadHistory(ID)
    s().focusSession(ID)
    s().setStickToBottom(ID, false)
    const load = vi.spyOn(mock.messages, 'load').mockReturnValueOnce(new Promise(() => {}))
    mock.heldMessages.set(ID, seqs(1, 300).map(textRow))
    mock.emit({ type: 'history_synced', sessionId: ID, added: 200 })
    for (const seq of seqs(301, 450)) mock.emit({ type: 'user_message', sessionId: ID, seq, text: `line ${seq}` })
    expect(load).toHaveBeenCalledTimes(1)
    await missedWhileAway(mock, 700)
    expect(held()).toEqual([...seqs(1, 100), ...seqs(601, 701)])
    expect(cursor().gap).toEqual({ after: 100, before: 601 })
  })

  async function onAComputer() {
    const mock = await far(seqs(1, 100))
    const machine = await mock.machines.add({ name: 'Box', sshTarget: 'me@box' })
    mock.heldSessions.set(ID, sessionInfo(ID, { machine: machine.id, live: false }))
    useStore.setState((st) => ({ sessions: { ...st.sessions, [ID]: { ...st.sessions[ID]!, machine: machine.id } }, machines: { [machine.id]: machine } }))
    const says = (seq: number) => mock.emit({ type: 'user_message', sessionId: ID, seq, text: `line ${seq}` })
    return {
      leaves: () => mock.emit({ type: 'machine_status', machine: { ...machine, status: 'unreachable' } }),
      missed(last: number) {
        mock.heldMessages.set(ID, seqs(1, last).map(textRow))
        mock.emit({ type: 'machine_resync', machineId: machine.id })
      },
      says,
      returnsWith(last: number) {
        mock.heldMessages.set(ID, seqs(1, last - 1).map(textRow))
        says(last)
        mock.emit({ type: 'machine_status', machine })
        mock.emit({ type: 'machine_resync', machineId: machine.id })
      },
      holdNextPage() {
        const real = mock.messages.load.bind(mock.messages)
        let land!: () => void
        vi.spyOn(mock.messages, 'load').mockImplementationOnce(async (p) => {
          const page = await real(p)
          await new Promise<void>((r) => (land = r))
          return page
        })
        return async () => {
          await vi.waitFor(() => land())
          await s().loadHistory(ID)
        }
      },
    }
  }

  it('are marked where a computer left, also when its rows come in before it says that some were missed (#3136)', async () => {
    const computer = await onAComputer()
    await s().loadHistory(ID)
    s().focusSession(ID)
    s().setStickToBottom(ID, false)
    computer.leaves()
    computer.returnsWith(351)
    await s().loadHistory(ID)
    expect(held()).toEqual([...seqs(1, 100), ...seqs(252, 351)])
    expect(cursor().gap).toEqual({ after: 100, before: 252 })
  })

  it('are marked where a computer says that some were missed, though nobody saw it leave (#3136)', async () => {
    const computer = await onAComputer()
    await s().loadHistory(ID)
    s().focusSession(ID)
    s().setStickToBottom(ID, false)
    computer.missed(350)
    computer.says(351)
    await vi.waitFor(() => expect(held()).toEqual([...seqs(1, 100), ...seqs(252, 351)]))
    expect(cursor().gap).toEqual({ after: 100, before: 252 })
  })

  it('are marked below a page that was read before the computer left and lands after it (#3136)', async () => {
    const computer = await onAComputer()
    const firstPageLands = computer.holdNextPage()
    s().focusSession(ID)
    s().setStickToBottom(ID, false)
    void s().loadHistory(ID)
    computer.leaves()
    await firstPageLands()
    expect(held()).toEqual(seqs(1, 100))

    const secondPageLands = computer.holdNextPage()
    computer.returnsWith(351)
    await vi.waitFor(() => expect(s().platform!.messages.load).toHaveBeenCalled())
    computer.leaves()
    await secondPageLands()
    expect(held()).toEqual([...seqs(1, 100), ...seqs(252, 351)])

    computer.returnsWith(702)
    await s().loadHistory(ID)
    expect(held()).toEqual([...seqs(1, 100), ...seqs(603, 702)])
    expect(cursor().gap).toEqual({ after: 100, before: 603 })
    expect(s().missedAfter).toEqual({})
  })

  it('are marked from the last loss on once a jump has opened the conversation again (#3136)', async () => {
    const mock = await far(seqs(1, 300))
    await s().loadHistory(ID)
    mock.emit({ type: 'history_synced', sessionId: ID, added: 1 })
    useStore.setState((st) => ({ history: Object.fromEntries(Object.entries(st.history).filter(([id]) => id !== ID)) }))
    await jump(250)
    expect(s().missedAfter).toEqual({})
  })

  it('are none below a jump that opened the conversation after a loss, however many rows come in live from then on (#3136)', async () => {
    const mock = await far(seqs(1, 300))
    mock.setConnectionState('resync_required')
    await s().recoverAfterReconnect(true)
    expect(s().missedAfter).toHaveProperty(ID)
    await jump(250)
    s().setStickToBottom(ID, false)
    for (const seq of seqs(301, 450)) mock.emit({ type: 'user_message', sessionId: ID, seq, text: `line ${seq}` })
    mock.emit({ type: 'history_synced', sessionId: ID, added: 0 })
    await s().loadHistory(ID)
    expect(held()).toEqual(seqs(151, 450))
    expect(cursor().gap).toBeUndefined()
  })

  it.each([100, 200])('are none above the first of exactly %i messages', async (stored) => {
    await far(seqs(1, stored))
    await s().loadHistory(ID)
    if (stored > 100) await s().loadOlder(ID)
    expect(held()).toEqual(seqs(1, stored))
    expect(cursor().more).toBe(false)
  })

  it('leave with the rows above them when the person leaves, and no question from up there is pinned', async () => {
    const mock = await far(seqs(1, 1000))
    mock.heldMessages.set(ID, seqs(1, 1000).map((n) => ({ ...textRow(n), role: n > 900 ? ('assistant' as const) : ('user' as const) })))
    await jump(500)
    s().focusSession('other')
    expect(held()).toEqual(seqs(951, 1000))
    expect(cursor()).toEqual({ oldestSeq: 951, more: true, loading: false, gap: undefined })
    expect(s().askBefore[ID]).toBeUndefined()
  })
})

describe('a page of history that holds mail (#3099)', () => {
  const ID = 'mailed'
  const MAILS = [5, 120, 230]
  const rows = Array.from({ length: 260 }, (_, i) =>
    MAILS.includes(i + 1)
      ? { sessionId: ID, seq: i + 1, role: 'system' as const, kind: 'marker' as const, payload: { type: 'notice', level: 'info', from: 'Centralu', label: 'mail', text: '1 message', mail: [{ messageId: `m_${i + 1}` }] }, ts: i + 1 }
      : { sessionId: ID, seq: i + 1, role: 'user' as const, kind: 'text' as const, payload: { text: `line ${i + 1}` }, ts: i + 1 },
  )
  const s = () => useStore.getState()

  it.each([
    ['the newest page', 230, async () => void s().focusSession(ID)],
    ['an older page', 120, async () => {
      s().focusSession(ID)
      await vi.waitFor(() => expect(s().history[ID]).toMatchObject({ oldestSeq: 161, loading: false }))
      void s().loadOlder(ID)
    }],
    ['the page of a search hit', 5, async () => void s().openSearchHit(ID, 5)],
  ])('%s comes in with its mail read, so none of its rows moves into or out of a run', async (_page, seq, open) => {
    const mock = new MockPlatform()
    mock.heldSessions.set(ID, sessionInfo(ID, { live: false }))
    mock.heldMessages.set(ID, rows)
    let answer!: () => void
    const answered = new Promise<void>((r) => (answer = r))
    const asked: string[] = []
    mock.mail.peek = async ({ id }) => {
      asked.push(id)
      if (id === `m_${seq}`) await answered
      throw Object.assign(new Error('no longer kept'), { code: 'refused' })
    }
    await s().attach(mock)
    const mailRowWithoutItsMail = vi.fn()
    useStore.subscribe((now) => {
      if (now.chat[ID]?.some((row) => row.storedSeq === seq) && now.mailPeeks[`m_${seq}`]?.state !== 'gone') mailRowWithoutItsMail()
    })
    await open()
    await vi.waitFor(() => expect(asked).toContain(`m_${seq}`))
    answer()
    await vi.waitFor(() => expect(s().chat[ID]?.some((row) => row.storedSeq === seq)).toBe(true))
    expect(mailRowWithoutItsMail).not.toHaveBeenCalled()
  })
})

describe('pages that wait for their mail at the same time (#3099)', () => {
  const mailRow = (id: string, seq: number, messageId: string) => ({ sessionId: id, seq, role: 'system' as const, kind: 'marker' as const, payload: { type: 'notice', level: 'info', from: 'Centralu', label: 'mail', text: '1 message', mail: [{ messageId }] }, ts: seq })
  const textRow = (id: string, seq: number) => ({ sessionId: id, seq, role: 'user' as const, kind: 'text' as const, payload: { text: `line ${seq}` }, ts: seq })
  const refused = Object.assign(new Error('no longer kept'), { code: 'refused' })
  const s = () => useStore.getState()

  async function twoWith(mailOf: Record<string, string>) {
    const mock = new MockPlatform()
    for (const [id, messageId] of Object.entries(mailOf)) {
      mock.heldSessions.set(id, sessionInfo(id, { live: false }))
      mock.heldMessages.set(id, [textRow(id, 1), mailRow(id, 2, messageId)])
    }
    const asked: ((e: Error) => void)[] = []
    mock.mail.peek = () => new Promise((_, reject) => asked.push(reject))
    await s().attach(mock)
    return { mock, asked }
  }

  it.each([
    ['the same mail', { left: 'm_1', right: 'm_1' }],
    ['two mails', { left: 'm_1', right: 'm_2' }],
  ])('two conversations with %s each come in with it, also when both answers come at once', async (_which, mailOf) => {
    const { asked } = await twoWith(mailOf)
    const unread = vi.fn()
    useStore.subscribe((now) => {
      for (const [id, messageId] of Object.entries(mailOf)) if (now.chat[id]?.length && now.mailPeeks[messageId]?.state !== 'gone') unread(id)
    })
    const loads = Object.keys(mailOf).map((id) => s().loadHistory(id))
    await vi.waitFor(() => expect(asked).toHaveLength(2))
    for (const answer of asked) answer(refused)
    await Promise.all(loads)
    expect(Object.keys(mailOf).map((id) => s().chat[id]?.length)).toEqual([2, 2])
    expect(unread).not.toHaveBeenCalled()
  })

  it('a page whose mail answers after a newer read of the same conversation is dropped', async () => {
    const { mock, asked } = await twoWith({ left: 'm_1' })
    const first = s().loadHistory('left')
    await vi.waitFor(() => expect(asked).toHaveLength(1))
    mock.heldMessages.set('left', [textRow('left', 1)])
    await s().loadHistory('left', { rowsChanged: true })
    asked[0]!(refused)
    await first
    expect(s().chat['left']).toHaveLength(1)
  })

  it.each([
    ['fails after its page read it', ['page', 'live']],
    ['failed before its page read it', ['live', 'page']],
  ] as const)('a mail whose own read %s stays read', async (_when, order) => {
    const { mock } = await twoWith({ left: 'm_1' })
    const mail = { id: 'm_1', body: 'Which branch?' } as MailItem
    const asked: { read: () => void; fail: () => void }[] = []
    mock.mail.peek = () => new Promise((resolve, reject) => asked.push({ read: () => resolve({ mail }), fail: () => reject(new Error('link down')) }))
    const live = s().peekMail(['m_1'])
    const page = s().loadHistory('left')
    await vi.waitFor(() => expect(asked).toHaveLength(2))
    const answer = { live: () => (asked[0]!.fail(), live), page: () => (asked[1]!.read(), page) }
    for (const which of order) await answer[which]()
    expect(s().mailPeeks['m_1']).toEqual({ state: 'read', mail })
  })

  it('a mail that does not answer holds its page five seconds, then says so in its row', async () => {
    const { asked } = await twoWith({ left: 'm_1' })
    vi.useFakeTimers()
    try {
      const load = s().loadHistory('left')
      await vi.advanceTimersByTimeAsync(4_900)
      expect(asked).toHaveLength(1)
      expect(s().chat['left']).toBeUndefined()
      await vi.advanceTimersByTimeAsync(200)
      await load
      expect(s().chat['left']).toHaveLength(2)
      expect(s().mailPeeks['m_1']).toEqual({ state: 'failed', reason: 'Reading it took too long' })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the cursor for a session where an event arrives before history (#79)', () => {
  const rows = (id: string, n: number, from = 1) =>
    Array.from({ length: n }, (_, i) => ({
      sessionId: id, seq: from + i, role: 'user' as const, kind: 'text' as const,
      payload: { text: `L${from + i}` }, ts: from + i,
    }))
  const L = (n: number) => Array.from({ length: n }, (_, i) => `L${i + 1}`)

  async function openBigFirst(mock: MockPlatform, id: string) {
    mock.heldSessions.set(id, sessionInfo(id))
    mock.heldMessages.set(id, rows(id, 1000))
    useStore.getState().focusSession(id)
    await vi.waitFor(() => expect(useStore.getState().history[id]).toBeDefined())
  }

  it.each([
    ['the first page', 50],
    ['an older page', 200],
  ])('A: no gap in the middle even when the render key is lower than the stored number — the key overlapping %s\'s number still leaves the viewed row\'s key untouched', async (_where, over) => {
    const mock = new MockPlatform()
    mock.heldSessions.set('a79-probe', sessionInfo('a79-probe'))
    mock.heldSessions.set('a79', sessionInfo('a79'))
    await useStore.getState().attach(mock)
    mock.emit({ sessionId: 'a79-probe', type: 'tool_call', callId: 'p', summary: { tool: 'Read', title: 'probe' } } as never)
    const n = useStore.getState().chat['a79-probe']![0]!.seq + over
    mock.heldMessages.set('a79', rows('a79', n))

    mock.emit(delta('a79', 'LIVE-D'))
    const key = useStore.getState().chat['a79']![0]!.seq
    expect(key).toBeLessThan(n)
    useStore.getState().focusSession('a79')

    expect(await readAll('a79')).toEqual([...L(n), 'LIVE-D'])
    const chat = useStore.getState().chat['a79']!
    expect(chat.find((i) => line(i) === 'LIVE-D')!.seq).toBe(key)
    expect(new Set(chat.map((i) => i.seq)).size).toBe(chat.length)
  })

  it('A2: the newest page is not appended twice even when the render key is higher than the stored number', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('a2-79', sessionInfo('a2-79'))
    mock.heldMessages.set('a2-79', rows('a2-79', 20))
    await useStore.getState().attach(mock)
    await openBigFirst(mock, 'a2-big')

    mock.emit(delta('a2-79', 'LIVE-S'))
    expect(useStore.getState().chat['a2-79']![0]!.seq).toBeGreaterThan(21)
    useStore.getState().focusSession('a2-79')

    expect(await readAll('a2-79')).toEqual([...L(20), 'LIVE-S'])
  })

  it('B: a message arriving mid-read never causes the fetched page to be discarded', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('b79', sessionInfo('b79'))
    mock.heldMessages.set('b79', rows('b79', 250))
    await useStore.getState().attach(mock)

    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const real = mock.messages.load.bind(mock.messages)
    mock.messages.load = async (...args: Parameters<typeof real>) => {
      const page = real(...args)
      await gate
      return page
    }
    useStore.getState().focusSession('b79')
    mock.emit(delta('b79', 'LIVE'))
    release()
    mock.messages.load = real

    expect(await readAll('b79')).toEqual([...L(250), 'LIVE'])
  })

  it("an app's requested agent's session: created in the background and opened for the first time only after it finished still shows everything exactly once (reproducing the measured incident)", async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    await openBigFirst(mock, 'app79-big')

    const info = sessionInfo('app79', { appId: 'notes' })
    mock.heldSessions.set('app79', info)
    mock.emit({ type: 'session_created', sessionId: 'app79', session: info } as never)
    const fromApp = { appId: 'notes', projectId: 'p1', name: 'Notes' }
    mock.emit({ type: 'user_message', sessionId: 'app79', seq: 0, text: 'Make a note', fromApp } as never)
    mock.emit({ type: 'tool_call', sessionId: 'app79', callId: 'r', summary: { tool: 'Read', title: 'Read note.md' } } as never)
    mock.emit({ type: 'tool_result', sessionId: 'app79', callId: 'r', ok: true, summary: 'empty' } as never)
    mock.emit({ type: 'tool_call', sessionId: 'app79', callId: 'w', summary: { tool: 'Write', title: 'Write note.md' } } as never)
    mock.emit({ type: 'tool_result', sessionId: 'app79', callId: 'w', ok: true, summary: 'written' } as never)
    mock.emit(delta('app79', 'Done.'))
    mock.emit({ type: 'turn_complete', sessionId: 'app79' } as never)
    expect(useStore.getState().history['app79']).toBeUndefined()
    const key = useStore.getState().chat['app79']!.find((i) => line(i) === 'Write note.md')!.seq

    useStore.getState().focusSession('app79')

    expect(await readAll('app79')).toEqual(['Make a note', 'Read note.md', 'Write note.md', 'Done.'])
    const write = useStore.getState().chat['app79']!.find((i) => line(i) === 'Write note.md')
    expect(write).toMatchObject({ seq: key, result: 'written', ok: true })
  })

  it('events replayed by the initial connection each appear exactly once, in their proper place, even overlapping the page', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('r79', sessionInfo('r79'))
    const approval = { type: 'approval_request', sessionId: 'r79', seq: 30, requestId: 'old', detail: { kind: 'command', command: 'old command' } }
    const resolved = { type: 'approval_resolved', sessionId: 'r79', seq: 31, requestId: 'old', decision: 'allow' }
    const stored = rows('r79', 150).map((r) =>
      r.seq === 148 || r.seq === 150 ? { ...r, role: 'assistant' as const, payload: { text: `L${r.seq}` } }
      : r.seq === 30 || r.seq === 31 ? { ...r, role: 'system' as const, kind: 'approval' as const, payload: r.seq === 30 ? approval : resolved }
      : r,
    )
    mock.heldMessages.set('r79', stored as never)

    const replay = [
      { type: 'user_message', sessionId: 'r79', seq: 21, text: 'L21' },
      approval,
      resolved,
      { type: 'message_delta', sessionId: 'r79', seq: 148, role: 'assistant', text: 'L148' },
      { type: 'user_message', sessionId: 'r79', seq: 149, text: 'L149' },
      { type: 'message_delta', sessionId: 'r79', seq: 150, role: 'assistant', text: '150' },
    ]
    for (const e of replay) useStore.getState().dispatchEvent(e as NormalizedEvent)
    await useStore.getState().attach(mock)
    expect(useStore.getState().chat['r79']!.map(line)).toEqual(['L21', 'old command', 'L148', 'L149', '150'])

    useStore.getState().focusSession('r79')

    expect(await readAll('r79')).toEqual(L(150).filter((t) => t !== 'L30' && t !== 'L31'))
  })

  it('history stands first, and an event for the same row that follows is never drawn twice', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('q79', sessionInfo('q79'))
    mock.heldMessages.set('q79', [
      ...rows('q79', 8),
      { sessionId: 'q79', seq: 9, role: 'system', kind: 'tool_call', payload: { callId: 'c9', summary: { tool: 'Read', title: 'T9' } }, ts: 9 },
      { sessionId: 'q79', seq: 10, role: 'system', kind: 'marker', payload: { type: 'compaction', sessionId: 'q79', failed: false }, ts: 10 },
    ])
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('q79')
    await vi.waitFor(() => expect(useStore.getState().history['q79']).toBeDefined())

    for (const e of [
      { type: 'user_message', sessionId: 'q79', seq: 8, text: 'L8' },
      { type: 'tool_call', sessionId: 'q79', seq: 9, callId: 'c9', summary: { tool: 'Read', title: 'T9' } },
      { type: 'compaction', sessionId: 'q79', seq: 10, failed: false },
    ]) useStore.getState().dispatchEvent(e as NormalizedEvent)

    expect(useStore.getState().chat['q79']!.map(line)).toEqual([...L(8), 'T9', 'Earlier messages were compacted here'])
  })

  it('a streaming message is never truncated by merging with history — the screen version is longer than the stored text', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('s79', sessionInfo('s79'))
    mock.heldMessages.set('s79', rows('s79', 10))
    await useStore.getState().attach(mock)
    mock.emit(delta('s79', 'Hel'))

    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const real = mock.messages.load.bind(mock.messages)
    mock.messages.load = async (...args: Parameters<typeof real>) => {
      const page = real(...args)
      await gate
      return page
    }
    useStore.getState().focusSession('s79')
    mock.emit(delta('s79', 'lo'))
    release()
    mock.messages.load = real

    expect(await readAll('s79')).toEqual([...L(10), 'Hello'])
  })

  it('a tail (a sent message and an image numbered, an error not) already in history shows only once, and an approval row stays in its own place', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('e79', sessionInfo('e79'))
    mock.heldSessions.set('e79-other', sessionInfo('e79-other'))
    mock.heldMessages.set('e79', rows('e79', 5))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('e79-other')

    mock.emit({ type: 'approval_request', sessionId: 'e79', requestId: 'q1', detail: { kind: 'command', command: 'rm -rf build' } } as never)
    mock.emit({ type: 'approval_resolved', sessionId: 'e79', requestId: 'q1', decision: 'allow' } as never)
    await useStore.getState().send('e79', 'Hi')
    mock.emit({ type: 'message_image', sessionId: 'e79', mime: 'image/png', data: 'aWJs' } as never)
    const error = { type: 'error', sessionId: 'e79', error: { code: 'internal', message: 'boom', retryable: false } }
    mock.heldMessages.get('e79')!.push({ sessionId: 'e79', seq: 10, role: 'system', kind: 'marker', payload: error, ts: 10 })
    useStore.getState().dispatchEvent(error as NormalizedEvent)
    expect(useStore.getState().chat['e79']!.map((i) => i.storedSeq)).toEqual([6, 8, 9, undefined])

    useStore.getState().focusSession('e79')

    expect(await readAll('e79')).toEqual([
      ...L(5), 'rm -rf build', 'Hi', 'image', 'boom',
    ])
  })

  it('a session restored by importing also has each row exactly once when read back to the end — a number already on screen is never appended a second time', async () => {
    const mock = new MockPlatform()
    mock.externalHistory.set('ext-79', Array.from({ length: 150 }, (_, i) => ({ role: 'user' as const, text: `L${i + 1}` })))
    await useStore.getState().attach(mock)
    const p = await trustedProject(useStore,'/tmp/imp79')
    const info = await useStore.getState().createSession(p.id, { resumeExternalId: 'ext-79', importHistory: true })

    expect(await readAll(info.id)).toEqual(L(150))
  })

  it('a message that started with an unstored, unnumbered empty chunk still receives the stored number of the chunk that follows — it is never duplicated when merging', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('d79', sessionInfo('d79'))
    mock.heldMessages.set('d79', rows('d79', 3))
    await useStore.getState().attach(mock)

    useStore.getState().dispatchEvent(delta('d79', ''))
    mock.emit(delta('d79', 'Answer'))
    useStore.getState().focusSession('d79')

    expect(await readAll('d79')).toEqual([...L(3), 'Answer'])
  })

  it('when trimming the window, the cursor is still the stored number even if the top row is a live one', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('t79', sessionInfo('t79'))
    mock.heldSessions.set('t79-other', sessionInfo('t79-other'))
    mock.heldMessages.set('t79', rows('t79', 120))
    await useStore.getState().attach(mock)
    await openBigFirst(mock, 't79-big')
    useStore.getState().focusSession('t79')
    await vi.waitFor(() => expect(useStore.getState().history['t79']).toBeDefined())

    for (let i = 121; i <= 180; i++) {
      mock.emit({ sessionId: 't79', type: 'tool_call', callId: `c${i}`, summary: { tool: 'Read', title: `L${i}` } } as never)
    }
    useStore.getState().focusSession('t79-other')
    expect(useStore.getState().chat['t79']).toHaveLength(50)
    expect(useStore.getState().history['t79']!.oldestSeq).toBe(131)

    useStore.getState().focusSession('t79')
    expect(await readAll('t79')).toEqual(L(180))
  })

  it('a session that is never on screen does not keep every event it receives', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('off-bg', sessionInfo('off-bg'))
    mock.heldSessions.set('off-seen', sessionInfo('off-seen'))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('off-seen')

    for (let i = 1; i <= 300; i++) {
      mock.emit({ sessionId: 'off-bg', type: 'tool_call', callId: `c${i}`, summary: { tool: 'Read', title: `L${i}` } } as never)
    }
    expect(useStore.getState().chat['off-bg']!.length).toBeLessThanOrEqual(100)

    useStore.getState().focusSession('off-bg')
    expect(await readAll('off-bg')).toEqual(L(300))
  })

  const emit = (mock: MockPlatform, id: string, from: number, to: number) => {
    for (let i = from; i <= to; i++) {
      mock.emit(delta(id, `L${i}`))
      mock.emit({ sessionId: id, type: 'turn_complete' })
    }
  }

  it('the conversation on screen is cut to its window while its view is at the bottom, and keeps what arrives once the person scrolled up', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('on-read', sessionInfo('on-read'))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('on-read')
    await vi.waitFor(() => expect(useStore.getState().history['on-read']).toBeDefined())

    emit(mock, 'on-read', 1, 300)
    expect(useStore.getState().chat['on-read']!.length).toBeLessThanOrEqual(150)

    useStore.getState().setStickToBottom('on-read', false)
    const kept = useStore.getState().chat['on-read']!.length
    emit(mock, 'on-read', 301, 360)
    expect(useStore.getState().chat['on-read']).toHaveLength(kept + 60)
    expect(await readAll('on-read')).toEqual(L(360))
  })

  it('a long run of tool calls on screen keeps the rows above it, and the cut comes once enough is said after it', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('on-tools', sessionInfo('on-tools'))
    mock.heldMessages.set('on-tools', rows('on-tools', 80))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('on-tools')
    expect(await readAll('on-tools')).toEqual(L(80))
    const pages = vi.spyOn(mock.messages, 'load')

    for (let i = 81; i <= 380; i++) {
      mock.emit({ sessionId: 'on-tools', type: 'tool_call', callId: `c${i}`, summary: { tool: 'Read', title: `L${i}`, paths: [] } })
      mock.emit({ sessionId: 'on-tools', type: 'tool_result', callId: `c${i}`, ok: true, summary: 'ok' })
    }
    expect(useStore.getState().chat['on-tools']!.map(line)).toEqual(L(380))
    emit(mock, 'on-tools', 381, 449)
    expect(useStore.getState().chat['on-tools']).toHaveLength(449)
    emit(mock, 'on-tools', 450, 450)
    expect(useStore.getState().chat['on-tools']!.map(line)).toEqual(L(450).slice(51))
    expect(pages).not.toHaveBeenCalled()
  })

  it('a cut that takes the question keeps it as the question above the window, with no call and no gap, through every later cut', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('on-ask', sessionInfo('on-ask'))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('on-ask')
    await vi.waitFor(() => expect(useStore.getState().history['on-ask']).toBeDefined())
    await useStore.getState().send('on-ask', 'Fix the build')
    const asks = vi.spyOn(mock.messages, 'load')
    const asked = () => {
      const st = useStore.getState()
      return [st.askBefore['on-ask']?.beforeSeq === st.history['on-ask']?.oldestSeq, st.askBefore['on-ask']?.row]
    }

    emit(mock, 'on-ask', 1, 160)
    expect(useStore.getState().chat['on-ask']!.some((i) => i.kind === 'user')).toBe(false)
    expect(asked()).toEqual([true, expect.objectContaining({ kind: 'user', text: 'Fix the build' })])
    emit(mock, 'on-ask', 161, 300)
    expect(asked()).toEqual([true, expect.objectContaining({ kind: 'user', text: 'Fix the build' })])
    expect(asks).not.toHaveBeenCalled()
  })

  it('a jump to an old row of the conversation on screen is not undone by the next event, and the next one after the reader moves on cuts it', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('on-hit', sessionInfo('on-hit'))
    mock.heldMessages.set('on-hit', rows('on-hit', 150))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('on-hit')
    expect(await readAll('on-hit')).toEqual(L(150))

    useStore.setState({ searchTargets: { 'on-hit': { seq: 10, at: 1 } } })
    emit(mock, 'on-hit', 151, 151)
    expect(useStore.getState().chat['on-hit']).toHaveLength(151)

    useStore.getState().clearSearchTarget('on-hit', 1)
    emit(mock, 'on-hit', 152, 152)
    expect(useStore.getState().chat['on-hit']).toHaveLength(100)
  })

  it('grid panels at the bottom are cut, the focused one among them, and a panel scrolled up keeps its rows', async () => {
    const mock = new MockPlatform()
    for (const id of ['g-a', 'g-b', 'g-c']) {
      mock.heldSessions.set(id, sessionInfo(id))
      mock.heldMessages.set(id, rows(id, 150))
    }
    await useStore.getState().attach(mock)
    useStore.setState({
      view: 'grid',
      gridPanels: [
        { kind: 'session', sessionId: 'g-a' },
        { kind: 'session', sessionId: 'g-b' },
        { kind: 'session', sessionId: 'g-c' },
      ],
    })
    for (const id of ['g-c', 'g-b', 'g-a']) {
      useStore.getState().focusSession(id, { preferGrid: true })
      expect(await readAll(id)).toEqual(L(150))
    }
    useStore.getState().setStickToBottom('g-c', false)
    for (const id of ['g-a', 'g-b', 'g-c']) emit(mock, id, 151, 151)

    const chat = useStore.getState().chat
    expect([chat['g-a']!.length, chat['g-b']!.length, chat['g-c']!.length]).toEqual([100, 100, 151])
  })

  it('the conversation on screen is not cut while a page of its history is on the way, and is once the page has landed', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('on-paging', sessionInfo('on-paging'))
    mock.heldMessages.set('on-paging', rows('on-paging', 130))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('on-paging')
    await vi.waitFor(() => expect(useStore.getState().history['on-paging']).toMatchObject({ oldestSeq: 31, more: true }))

    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const real = mock.messages.load.bind(mock.messages)
    mock.messages.load = async (...args: Parameters<typeof real>) => {
      const page = await real(...args)
      await gate
      return page
    }
    const paging = useStore.getState().loadOlder('on-paging')
    emit(mock, 'on-paging', 131, 190)
    release()
    await paging
    mock.messages.load = real
    expect(useStore.getState().chat['on-paging']!.map(line)).toEqual(L(190))

    emit(mock, 'on-paging', 191, 191)
    expect(useStore.getState().chat['on-paging']).toHaveLength(100)
  })

  it('an off-screen conversation is not cut while a page of its history is on the way', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('off-paging', sessionInfo('off-paging'))
    mock.heldSessions.set('off-paging-other', sessionInfo('off-paging-other'))
    mock.heldMessages.set('off-paging', rows('off-paging', 130))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('off-paging')
    await vi.waitFor(() => expect(useStore.getState().history['off-paging']).toBeDefined())
    useStore.getState().focusSession('off-paging-other')
    expect(useStore.getState().history['off-paging']).toMatchObject({ oldestSeq: 81, more: true })

    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const real = mock.messages.load.bind(mock.messages)
    mock.messages.load = async (...args: Parameters<typeof real>) => {
      const page = await real(...args)
      await gate
      return page
    }
    const paging = useStore.getState().loadOlder('off-paging')
    expect(useStore.getState().history['off-paging']!.loading).toBe(true)

    for (let i = 131; i <= 190; i++) {
      mock.emit({ sessionId: 'off-paging', type: 'tool_call', callId: `c${i}`, summary: { tool: 'Read', title: `L${i}` } } as never)
    }
    release()
    await paging
    mock.messages.load = real

    expect(useStore.getState().chat['off-paging']!.map(line)).toEqual(L(190))
  })

  it('a re-read in the middle of reading back keeps the pages already read, and the cursor with them', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('mid-read', sessionInfo('mid-read'))
    mock.heldMessages.set('mid-read', rows('mid-read', 350))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('mid-read')
    await vi.waitFor(() => expect(useStore.getState().history['mid-read']).toBeDefined())
    await useStore.getState().loadOlder('mid-read')
    await useStore.getState().loadOlder('mid-read')
    expect(useStore.getState().chat['mid-read']!.map(line)[0]).toBe('L51')

    mock.heldMessages.set('mid-read', rows('mid-read', 351))
    useStore.getState().dispatchEvent({ type: 'history_synced', sessionId: 'mid-read', added: 1 } as NormalizedEvent)
    await vi.waitFor(() => expect(useStore.getState().chat['mid-read']!.map(line).at(-1)).toBe('L351'))

    expect(useStore.getState().chat['mid-read']!.map(line)).toEqual(L(351).slice(50))
    expect(useStore.getState().history['mid-read']).toMatchObject({ oldestSeq: 51, more: true, loading: false })
    expect(await readAll('mid-read')).toEqual(L(351))
  })

  it('a page of older rows that lands after a re-read moved the cursor is dropped, leaving no gap', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('raced', sessionInfo('raced'))
    mock.heldMessages.set('raced', rows('raced', 350))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('raced')
    await vi.waitFor(() => expect(useStore.getState().history['raced']).toMatchObject({ oldestSeq: 251 }))

    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const real = mock.messages.load.bind(mock.messages)
    mock.messages.load = async (...args: Parameters<typeof real>) => {
      const page = await real(...args)
      if (args[0].beforeSeq !== undefined) await gate
      return page
    }
    const paging = useStore.getState().loadOlder('raced')

    mock.heldMessages.set('raced', rows('raced', 450))
    await useStore.getState().loadHistory('raced')
    expect(useStore.getState().history['raced']).toMatchObject({ oldestSeq: 351 })

    release()
    await paging
    mock.messages.load = real

    expect(await readAll('raced')).toEqual(L(450))
  })

  it.each(['assistant', 'grid'] as const)(
    'the focused session under the %s is cut to its window when it was left at the bottom, and keeps everything when left scrolled up',
    async (view) => {
      const mock = new MockPlatform()
      mock.heldSessions.set('off-kept', sessionInfo('off-kept'))
      mock.heldMessages.set('off-kept', rows('off-kept', 150))
      await useStore.getState().attach(mock)
      useStore.getState().focusSession('off-kept')
      expect(await readAll('off-kept')).toEqual(L(150))

      useStore.getState().setView(view)
      useStore.getState().setStickToBottom('off-kept', false)
      emit(mock, 'off-kept', 151, 151)
      expect(useStore.getState().focusedSessionId).toBe('off-kept')
      expect(useStore.getState().chat['off-kept']!.map(line)).toEqual(L(151))

      useStore.getState().setStickToBottom('off-kept', true)
      emit(mock, 'off-kept', 152, 152)
      expect(useStore.getState().chat['off-kept']).toHaveLength(100)
    },
  )
})

describe('the newest page of a session has one load in flight', () => {
  const rows = (id: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({ sessionId: id, seq: i + 1, role: 'user' as const, kind: 'text' as const, payload: { text: `L${i + 1}` }, ts: i + 1 }))
  const texts = (id: string) => (useStore.getState().chat[id] ?? []).map(line)

  async function gated(id: string, n: number) {
    const mock = new MockPlatform()
    mock.heldSessions.set(id, sessionInfo(id))
    mock.heldSessions.set('elsewhere', sessionInfo('elsewhere'))
    mock.heldMessages.set(id, rows(id, n))
    await useStore.getState().attach(mock)
    const real = mock.messages.load.bind(mock.messages)
    const asked: { answer: () => void; fail: () => void }[] = []
    vi.spyOn(mock.messages, 'load').mockImplementation((p) => {
      if (p.sessionId !== id) return real(p)
      const page = real(p)
      return new Promise((resolve, reject) => asked.push({ answer: () => resolve(page), fail: () => reject(new Error('Connection lost')) }))
    })
    return { mock, asked }
  }

  it('a second caller waits for the request already out, and both have the history', async () => {
    const { asked } = await gated('one', 3)
    useStore.getState().focusSession('one')
    const second = useStore.getState().loadHistory('one')
    expect(asked).toHaveLength(1)
    asked[0]!.answer()
    await second
    expect(texts('one')).toEqual(['L1', 'L2', 'L3'])
    void useStore.getState().loadHistory('one')
    expect(asked).toHaveLength(2)
  })

  it('a caller that joined a request which then failed asks for itself, even when that was the last try', async () => {
    const { asked } = await gated('fails', 3)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const first = useStore.getState().loadHistory('fails')
      for (const wait of RETRY_MS) {
        asked.at(-1)!.fail()
        await vi.advanceTimersByTimeAsync(wait)
      }
      expect(asked).toHaveLength(RETRY_MS.length + 1)
      const second = useStore.getState().loadHistory('fails')
      const third = useStore.getState().loadHistory('fails')
      expect(asked).toHaveLength(RETRY_MS.length + 1)
      asked.at(-1)!.fail()
      await vi.advanceTimersByTimeAsync(0)
      expect(asked).toHaveLength(RETRY_MS.length + 2)
      asked.at(-1)!.answer()
      await Promise.all([first, second, third])
      expect(texts('fails')).toEqual(['L1', 'L2', 'L3'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a caller during the wait before a retry does not wait for it', async () => {
    const { asked } = await gated('waits', 3)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      void useStore.getState().loadHistory('waits')
      asked[0]!.fail()
      await vi.advanceTimersByTimeAsync(0)
      void useStore.getState().loadHistory('waits')
      expect(asked).toHaveLength(2)
      asked[1]!.answer()
      await vi.advanceTimersByTimeAsync(0)
      expect(texts('waits')).toEqual(['L1', 'L2', 'L3'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a session left and trimmed while it loads, then opened again, has every row once', async () => {
    const { mock, asked } = await gated('left', 120)
    useStore.getState().focusSession('left')
    for (let i = 121; i <= 180; i++) mock.emit({ type: 'user_message', sessionId: 'left', seq: i, text: `L${i}` })
    useStore.getState().focusSession('elsewhere')
    expect(texts('left')).toHaveLength(50)
    useStore.getState().focusSession('left')
    mock.heldMessages.set('left', rows('left', 180))
    const joined = useStore.getState().loadHistory('left')
    asked[0]!.answer()
    expect(asked).toHaveLength(1)
    await joined
    vi.mocked(mock.messages.load).mockRestore()
    expect(await readAll('left')).toEqual(rows('left', 180).map((r) => r.payload.text))
  })

  it.each([
    ['a resync', (mock: MockPlatform) => mock.setConnectionState('resync_required')],
    ['a synced history', (mock: MockPlatform) => mock.emit({ type: 'history_synced', sessionId: 'again', added: 1 })],
  ])('%s during a load asks again, and the older answer coming last changes nothing', async (_what, happens) => {
    const { mock, asked } = await gated('again', 3)
    useStore.getState().focusSession('again')
    const now = rows('again', 4).map((r) => ({ ...r, payload: { text: `now ${r.payload.text}` } }))
    mock.heldMessages.set('again', now)
    happens(mock)
    await vi.waitFor(() => expect(asked).toHaveLength(2))
    const joined = useStore.getState().loadHistory('again')
    asked[1]!.answer()
    await joined
    asked[0]!.answer()
    await new Promise((r) => setTimeout(r, 0))
    expect(texts('again')).toEqual(now.map((r) => r.payload.text))
  })
})

describe('where the view of a conversation stands', () => {
  it('a view staying at the bottom wakes no store listener on each scroll', () => {
    const woken = vi.fn()
    const stop = useStore.subscribe(woken)
    useStore.getState().setStickToBottom('still', true)
    stop()
    expect(woken).not.toHaveBeenCalled()
  })
})

describe('an event arriving before history', () => {
  const many = (id: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      sessionId: id, seq: i + 1, role: 'user' as const, kind: 'text' as const,
      payload: { text: `line ${i + 1}` }, ts: i + 1,
    }))
  const quiet = [
    ['state_change', { type: 'state_change', state: 'idle' }],
    ['context_usage', { type: 'context_usage', used: 111693, window: 1000000, exactness: 'exact' }],
  ] as const

  it.each(quiet)('even if %s arrives first, clicking that session still shows history', async (_name, ev) => {
    const mock = new MockPlatform()
    mock.heldSessions.set('a', sessionInfo('a'))
    mock.heldSessions.set('b', sessionInfo('b'))
    mock.heldMessages.set('b', many('b', 50))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('a')

    mock.emit({ sessionId: 'b', ...ev } as unknown as NormalizedEvent)
    useStore.getState().focusSession('b')

    await vi.waitFor(() => expect(useStore.getState().chat['b']).toHaveLength(50))
    expect(useStore.getState().history['b']?.more).toBe(false)
  })

  it('a non-conversation event slipping in mid-read never discards history', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('c', sessionInfo('c'))
    mock.heldMessages.set('c', many('c', 30))
    await useStore.getState().attach(mock)

    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const real = mock.messages.load.bind(mock.messages)
    mock.messages.load = async (...args: Parameters<typeof real>) => {
      await gate
      return real(...args)
    }

    const loading = useStore.getState().loadHistory('c')
    mock.emit({ sessionId: 'c', type: 'state_change', state: 'idle' } as unknown as NormalizedEvent)
    release()
    await loading

    expect(useStore.getState().chat['c']).toHaveLength(30)
  })

  it.each(quiet)('%s never creates an empty slot for an unread session', async (_name, ev) => {
    const mock = new MockPlatform()
    mock.heldSessions.set('g', sessionInfo('g'))
    await useStore.getState().attach(mock)

    mock.emit({ sessionId: 'g', ...ev } as unknown as NormalizedEvent)

    expect(useStore.getState().chat['g']).toBeUndefined()
    expect(useStore.getState().sessions['g']).toBeDefined()
  })

  it('clicking a session with an empty slot and no cursor still calls history — no matter where the empty slot came from', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('a', sessionInfo('a'))
    mock.heldSessions.set('e', sessionInfo('e'))
    mock.heldMessages.set('e', many('e', 20))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('a')

    useStore.setState((s) => ({ chat: { ...s.chat, e: [] } }))
    useStore.getState().focusSession('e')

    await vi.waitFor(() => expect(useStore.getState().chat['e']).toHaveLength(20))
  })

  it('if the slot is still empty by the time history arrives, history fills it — no matter where the empty slot came from', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('f', sessionInfo('f'))
    mock.heldMessages.set('f', many('f', 25))
    await useStore.getState().attach(mock)

    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const real = mock.messages.load.bind(mock.messages)
    mock.messages.load = async (...args: Parameters<typeof real>) => {
      await gate
      return real(...args)
    }
    const loading = useStore.getState().loadHistory('f')
    useStore.setState((s) => ({ chat: { ...s.chat, f: [] } }))
    release()
    await loading

    expect(useStore.getState().chat['f']).toHaveLength(25)
  })

  it('even when a row already exists on screen, it is merged with history rather than cleared (the promise from 09-09, #79)', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('a', sessionInfo('a'))
    mock.heldSessions.set('d', sessionInfo('d'))
    mock.heldMessages.set('d', many('d', 40))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('a')

    mock.emit(delta('d', 'writing right now'))
    useStore.getState().focusSession('d')
    await new Promise((r) => setTimeout(r, 20))

    const chat = useStore.getState().chat['d']!
    expect(chat.map((i) => (i as { text?: string }).text)).toContain('writing right now')
    expect(useStore.getState().history['d']).toBeDefined()
  })
})

describe('inlineViewsFromHistory — a past card\'s app view slot', () => {
  const row = (seq: number, payload: Record<string, unknown>) =>
    ({ sessionId: 's-hist', seq, role: 'system' as const, kind: 'app_view' as const, payload, ts: 0 })
  const call = (seq: number, callId: string) =>
    ({ sessionId: 's-hist', seq, role: 'system' as const, kind: 'tool_call' as const, payload: { type: 'tool_call', callId, summary: { tool: 'mcp__app-viewer__show', title: 'show', paths: [] } }, ts: 0 })

  it('an open becomes a placeholder of unknown reopenability, a rejection a placeholder with only a reason — the same card lets the later row win', () => {
    const msgs = [
      call(1, 'c-open'),
      row(2, { type: 'app_view', callId: 'c-open', appId: 'viewer', projectId: 'p1', tool: 'show', phase: 'open' }),
      call(3, 'c-spoof'),
      row(4, { type: 'app_view', callId: 'c-spoof', appId: 'viewer', projectId: null, tool: 'spoof', phase: 'rejected', reason: 'This mini app does not serve ui://other/main' }),
      call(5, 'c-late'),
      row(6, { type: 'app_view', callId: 'c-late', appId: 'viewer', projectId: 'p1', tool: 'show', phase: 'open' }),
      row(7, { type: 'app_view', callId: 'c-late', appId: 'viewer', projectId: 'p1', tool: 'show', phase: 'rejected', reason: "This call's result points at ui://other/main" }),
      row(8, { type: 'app_view', phase: 'open' }),
    ]
    expect(inlineViewsFromHistory(msgs)).toEqual({
      'c-open': { callId: 'c-open', appId: 'viewer', projectId: 'p1', tool: 'show', state: 'parked', instanceId: null, kept: false, liveAt: 0 },
      'c-spoof': {
        callId: 'c-spoof', appId: 'viewer', projectId: null, tool: 'spoof', state: 'parked', instanceId: null, kept: false, liveAt: 0,
        rejected: 'This mini app does not serve ui://other/main', reason: 'This mini app does not serve ui://other/main',
      },
      'c-late': {
        callId: 'c-late', appId: 'viewer', projectId: 'p1', tool: 'show', state: 'parked', instanceId: null, kept: false, liveAt: 0,
        rejected: "This call's result points at ui://other/main", reason: "This call's result points at ui://other/main",
      },
    })
    expect(messagesToChat(msgs).map((i) => i.kind)).toEqual(['tool', 'tool', 'tool'])
  })
})

describe('the question a held window starts below (#2792)', () => {
  const turn = (id: string, n: number) => [
    { sessionId: id, seq: 1, role: 'user' as const, kind: 'text' as const, payload: { text: 'Fix the build' }, ts: 1 },
    ...Array.from({ length: n }, (_, i) => ({
      sessionId: id, seq: i + 2, role: 'assistant' as const, kind: 'text' as const, payload: { text: `step ${i}` }, ts: i + 2,
    })),
  ]

  async function opened(id: string, mock: MockPlatform) {
    mock.heldSessions.set(id, sessionInfo(id))
    mock.heldMessages.set(id, turn(id, 150))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession(id)
    await vi.waitFor(() => expect(useStore.getState().history[id]?.more).toBe(true))
    return useStore.getState().history[id]!.oldestSeq
  }

  it('is loaded on its own, a page above the held rows', async () => {
    const mock = new MockPlatform()
    const before = await opened('q1', mock)
    expect(useStore.getState().chat['q1']!.some((i) => i.kind === 'user')).toBe(false)
    await useStore.getState().loadAskBefore('q1', before)
    const asked = useStore.getState().askBefore['q1']!
    expect(asked.beforeSeq).toBe(before)
    expect(asked.row).toMatchObject({ kind: 'user', text: 'Fix the build', storedSeq: 1 })
  })

  it('is no question when an older host ignores the role and answers its latest row of any kind', async () => {
    const mock = new MockPlatform()
    const before = await opened('q2', mock)
    const load = mock.messages.load
    vi.spyOn(mock.messages, 'load').mockImplementation(({ sessionId: id, limit, beforeSeq }) => load({ sessionId: id, limit, beforeSeq }))
    await useStore.getState().loadAskBefore('q2', before)
    expect(useStore.getState().askBefore['q2']).toEqual({ beforeSeq: before, row: null })
  })

  it('a call that failed is asked again the next time, not kept as no question', async () => {
    const mock = new MockPlatform()
    const before = await opened('q4', mock)
    vi.spyOn(mock.messages, 'load').mockRejectedValueOnce(new Error('host gone'))
    await useStore.getState().loadAskBefore('q4', before)
    expect(useStore.getState().askBefore['q4']).toBeUndefined()
    await useStore.getState().loadAskBefore('q4', before)
    expect(useStore.getState().askBefore['q4']!.row).toMatchObject({ kind: 'user', text: 'Fix the build' })
  })

  it('an answer for a window that has since moved is dropped', async () => {
    const mock = new MockPlatform()
    const before = await opened('q3', mock)
    const load = mock.messages.load
    let answerLate = () => {}
    vi.spyOn(mock.messages, 'load').mockImplementationOnce((...a) => new Promise((done) => { answerLate = () => done(load(...a)) }))
    const first = useStore.getState().loadAskBefore('q3', before)
    await useStore.getState().loadAskBefore('q3', 2)
    answerLate()
    await first
    expect(useStore.getState().askBefore['q3']).toEqual({ beforeSeq: 2, row: expect.objectContaining({ storedSeq: 1 }) })
  })
})
