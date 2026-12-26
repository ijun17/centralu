import { describe, expect, it } from 'vitest'
import type { StoredMessage } from '@cc/protocol'
import { LEFT_ROWS, mergeBySeq, mergePage, prependPage, shownRows, trimWindow } from './historyPages.js'
import { keptAbove } from './missedRows.js'
import { bumpChatKeysAbove, messagesToChat, nextChatKey, type ChatItem } from './transcript.js'

describe('mergeBySeq', () => {
  it('puts the rows of several reads in order', () => {
    expect(mergeBySeq([{ seq: 3 }, { seq: 1 }], [{ seq: 2 }]).map((r) => r.seq)).toEqual([1, 2, 3])
  })

  it('keeps one row per seq, the later list winning', () => {
    const before = [{ seq: 1, text: 'old' }, { seq: 2, text: 'old' }]
    const after = [{ seq: 2, text: 'new' }, { seq: 3, text: 'new' }]
    expect(mergeBySeq(before, after)).toEqual([
      { seq: 1, text: 'old' },
      { seq: 2, text: 'new' },
      { seq: 3, text: 'new' },
    ])
  })

  it('is empty for nothing', () => {
    expect(mergeBySeq()).toEqual([])
    expect(mergeBySeq([], [])).toEqual([])
  })
})

const said = (seq: number, text: string, inputId = `id-${seq}`): StoredMessage =>
  ({ sessionId: 's', seq, role: 'user', kind: 'text', payload: { text, inputId }, ts: seq })
const answered = (seq: number, text: string): StoredMessage =>
  ({ sessionId: 's', seq, role: 'assistant', kind: 'text', payload: { text }, ts: seq })

function read(rows: StoredMessage[]): ChatItem[] {
  const items = messagesToChat(rows)
  bumpChatKeysAbove(items)
  return items
}

type Unkeyed = { [K in ChatItem['kind']]: Omit<Extract<ChatItem, { kind: K }>, 'seq'> }[ChatItem['kind']]
function live(row: Unkeyed): ChatItem {
  return { seq: nextChatKey() + 10_000, ...row } as ChatItem
}

const text = (it: ChatItem) => (it.kind === 'approval' ? `approval:${it.summary}` : 'text' in it ? it.text : it.kind)
const keysUnique = (items: ChatItem[]) => new Set(items.map((i) => i.seq)).size === items.length

describe('mergePage: the newest page against the rows already on screen', () => {
  it('an empty page leaves the screen as it is', () => {
    const have = [live({ kind: 'assistant', storedSeq: 4, text: 'kept' })]
    expect(mergePage(have, [], [])).toBe(have)
  })

  it('a screen row with a number on the page becomes one row, keeping the screen key', () => {
    const rows = [said(1, 'q'), answered(2, 'the full answer')]
    const onScreen = live({ kind: 'assistant', storedSeq: 2, text: 'the full' })
    const merged = mergePage([onScreen], read(rows), rows)
    expect(merged.map(text)).toEqual(['q', 'the full answer'])
    expect(merged[1]!.seq).toBe(onScreen.seq)
  })

  it('keeps the screen text of a message still streaming past what history stored', () => {
    const rows = [said(1, 'q'), answered(2, 'Here is')]
    const merged = mergePage([live({ kind: 'assistant', storedSeq: 2, text: 'Here is the rest, still coming' })], read(rows), rows)
    expect(merged.map(text)).toEqual(['q', 'Here is the rest, still coming'])
  })

  it('takes history when the screen holds only the tail a reconnect replayed', () => {
    const rows = [said(1, 'q'), answered(2, 'The whole reply, start to end')]
    const merged = mergePage([live({ kind: 'assistant', storedSeq: 2, text: 'to end' })], read(rows), rows)
    expect(merged.map(text)).toEqual(['q', 'The whole reply, start to end'])
  })

  it('drops screen rows older than the page, which loading older pages brings back in place', () => {
    const rows = [said(10, 'L10'), answered(11, 'L11')]
    const stale = live({ kind: 'user', storedSeq: 3, text: 'L3' })
    const merged = mergePage([stale, live({ kind: 'assistant', storedSeq: 11, text: 'L11' })], read(rows), rows)
    expect(merged.map(text)).toEqual(['L10', 'L11'])
  })

  it('keeps an approval inside the page range at its numbered place, since history never draws one', () => {
    const rows = [said(1, 'L1'), answered(2, 'L2'), answered(4, 'L4')]
    const approval = live({ kind: 'approval', storedSeq: 3, requestId: 'r', summary: 'make' })
    const merged = mergePage([approval], read(rows), rows)
    expect(merged.map(text)).toEqual(['L1', 'L2', 'approval:make', 'L4'])
  })

  it('appends what streamed after the page, in order, below it', () => {
    const rows = [said(1, 'L1'), answered(2, 'L2')]
    const after = [
      live({ kind: 'user', storedSeq: 3, text: 'L3' }),
      live({ kind: 'assistant', text: 'streaming, not stored yet' }),
    ]
    expect(mergePage(after, read(rows), rows).map(text)).toEqual(['L1', 'L2', 'L3', 'streaming, not stored yet'])
  })

  it('a message sent before the host confirmed it is the page row with its id, not a second copy, also below one with the same words', () => {
    const rows = [said(1, 'q'), answered(2, 'a'), said(3, 'and then?'), said(4, 'and then?')]
    const sent = live({ kind: 'user', text: 'and then?', pending: true, inputId: 'id-4' })
    const merged = mergePage([live({ kind: 'assistant', storedSeq: 2, text: 'a' }), sent], read(rows), rows)
    expect(merged.map(text)).toEqual(['q', 'a', 'and then?', 'and then?'])
    expect(merged[3]).toMatchObject({ seq: sent.seq, storedSeq: 4, pending: false })
  })

  it('a message with the same words from another session is not taken for the person\'s unconfirmed one', () => {
    const rows = [said(1, 'go')]
    rows[0]!.payload = { text: 'go', from: { sessionId: 'orch', name: 'Assistant' } }
    const merged = mergePage([live({ kind: 'user', text: 'go', pending: true })], read(rows), rows)
    expect(merged.map(text)).toEqual(['go', 'go'])
  })

  it('the page row of a pending send keeps the label the host stored, as a script’s (#2469)', () => {
    const rows = [said(1, 'go')]
    rows[0]!.payload = { text: 'go', fromScript: { credential: 'unnamed' }, inputId: 'mine' }
    const sent = live({ kind: 'user', text: 'go', pending: true, inputId: 'mine' })
    const merged = mergePage([sent], read(rows), rows)
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({ seq: sent.seq, storedSeq: 1, pending: false, fromScript: { credential: 'unnamed' } })
  })

  it('two screen rows for one stored number become one row', () => {
    const rows = [said(1, 'q'), answered(2, 'a')]
    const first = live({ kind: 'assistant', storedSeq: 2, text: 'a' })
    const merged = mergePage([first, live({ kind: 'assistant', storedSeq: 2, text: 'a' })], read(rows), rows)
    expect(merged.map(text)).toEqual(['q', 'a'])
    expect(merged[1]!.seq).toBe(first.seq)
  })

  it('a page row whose number is a render key already on screen gets a key of its own, and the screen row keeps its key', () => {
    const rows = [said(1, 'L1'), answered(2, 'L2'), said(3, 'L3')]
    const page = read(rows)
    const clash = { kind: 'assistant', seq: 2, text: 'live' } as ChatItem
    const merged = mergePage([clash], page, rows)
    expect(merged.map(text)).toEqual(['L1', 'L2', 'L3', 'live'])
    expect(merged.find((i) => text(i) === 'live')!.seq).toBe(2)
    expect(keysUnique(merged)).toBe(true)
  })
})

describe('prependPage: an older page above the screen', () => {
  it('puts the older rows above, without a second copy of a number already on screen', () => {
    const have = [live({ kind: 'user', storedSeq: 3, text: 'L3' }), live({ kind: 'assistant', storedSeq: 4, text: 'L4' })]
    const older = read([said(1, 'L1'), answered(2, 'L2'), said(3, 'L3')])
    expect(prependPage(have, older).map(text)).toEqual(['L1', 'L2', 'L3', 'L4'])
  })

  it('leaves the screen rows and their keys as they were, and rekeys an older row that clashes', () => {
    const onScreen = { kind: 'assistant', seq: 1, storedSeq: 9, text: 'L9' } as ChatItem
    const merged = prependPage([onScreen], read([said(1, 'L1')]))
    expect(merged.map(text)).toEqual(['L1', 'L9'])
    expect(merged[1]).toBe(onScreen)
    expect(keysUnique(merged)).toBe(true)
  })
})

describe('a message of the person whose fate is not known, with rows below it when the page lands', () => {
  const sent = (_?: unknown, i = 0) => live({ kind: 'user', text: 'SENT', pending: true, inputId: `mine-${i}` })
  const states = (items: ChatItem[]) => items.map((it) => (it.kind === 'user' && it.pending ? `${it.text} pending` : text(it)))
  const around = (...unsure: ChatItem[]) => [live({ kind: 'user', storedSeq: 100, text: 'L100' }), ...unsure, live({ kind: 'assistant', storedSeq: 102, text: 'L102' })]

  it.each([
    { what: 'arrived: is one with its row', unsure: 1, arrived: true, shown: ['L100', 'SENT', 'L102'] },
    { what: 'did not arrive: stays, still pending', unsure: 1, arrived: false, shown: ['L100', 'L102', 'SENT pending'] },
    { what: 'was sent twice and the second arrived: that one is its row', unsure: 2, arrived: true, shown: ['L100', 'SENT', 'L102', 'SENT pending'] },
  ])('$what', ({ unsure, arrived, shown }) => {
    const stored = [said(100, 'L100'), ...(arrived ? [said(101, 'SENT', `mine-${unsure - 1}`)] : []), answered(102, 'L102')]
    const waiting = Array.from({ length: unsure }, sent)
    const merged = mergePage(around(...waiting), messagesToChat(stored), stored)
    expect(states(merged)).toEqual(shown)
    if (arrived) expect(merged.find((it) => it.storedSeq === 101)?.seq).toBe(waiting.at(-1)!.seq)
  })

  it('is not taken for an earlier message with the same words that is on hand', () => {
    const stored = [said(100, 'SENT'), answered(102, 'L102')]
    const have = [live({ kind: 'user', storedSeq: 100, text: 'SENT' }), sent(), live({ kind: 'assistant', storedSeq: 102, text: 'L102' })]
    expect(states(mergePage(have, messagesToChat(stored), stored))).toEqual(['SENT', 'L102', 'SENT pending'])
  })

  it('is not cut off with the oldest rows, which go once it is settled', () => {
    const rows = Array.from({ length: 200 }, (_, i) => live({ kind: 'assistant', storedSeq: i + 1, text: `L${i + 1}` }))
    const withSent = (pending: boolean) => [...rows.slice(0, 20), { ...sent(), pending } as ChatItem, ...rows.slice(20)]
    expect(trimWindow(withSent(true), LEFT_ROWS)).toBeNull()
    expect(trimWindow(withSent(false), LEFT_ROWS)?.oldestSeq).toBe(151)
  })
})

describe('keptAbove: the pages already read back above a re-read page', () => {
  const page = [said(101, 'L101'), answered(102, 'L102')]
  const from = (oldestSeq: number, gap?: { after: number; before: number }) => ({ oldestSeq, more: true, loading: false, gap })
  const onHand = (...seqs: number[]) => seqs.map((seq) => live({ kind: 'user', storedSeq: seq, text: `L${seq}` }))
  const keeps = (...args: Parameters<typeof keptAbove>) => {
    const { kept, gap } = keptAbove(...args)
    return { kept: kept.map((it) => it.storedSeq), gap }
  }

  it.each([
    { what: 'nothing was missed: all from the cursor down to the page', missedAfter: undefined, gap: undefined },
    { what: 'the page reaches the last message before the loss: no gap', missedAfter: 100, gap: undefined },
    { what: 'one message lies between: a gap', missedAfter: 99, gap: { after: 99, before: 101 } },
  ])('$what', ({ missedAfter, gap }) => {
    const rows = missedAfter === 99 ? onHand(98, 99) : onHand(98, 99, 100)
    expect(keeps([...onHand(97), ...rows, ...onHand(101)], from(98), page, missedAfter)).toEqual({ kept: rows.map((it) => it.storedSeq), gap })
  })

  it('live rows from after the loss go into the gap with what was missed', () => {
    expect(keeps(onHand(50, 51, 90, 91, 101), from(50), page, 51)).toEqual({ kept: [50, 51], gap: { after: 51, before: 101 } })
  })

  it('a second loss widens the gap there is', () => {
    expect(keeps(onHand(10, 11, 50, 51), from(10, { after: 11, before: 50 }), page, 51)).toEqual({ kept: [10, 11], gap: { after: 11, before: 101 } })
  })

  it('keeps nothing when a gap of unknown size lies between the screen and the page', () => {
    expect(keeps(onHand(50, 51), from(50), page, undefined).kept).toEqual([])
  })

  it('keeps nothing below a jump that is still opening the conversation, whose cursor stands for no rows yet', () => {
    expect(keeps(onHand(50, 101), { ...from(40), opening: true }, page, 50).kept).toEqual([])
  })

  it('keeps nothing when the cursor is already at the page or nothing was read yet', () => {
    expect(keeps(onHand(101), from(101), page, undefined).kept).toEqual([])
    expect(keeps(onHand(101), undefined, page, undefined).kept).toEqual([])
    expect(keeps([], from(1), [], undefined).kept).toEqual([])
  })
})

describe('trimWindow: a conversation nobody looks at, cut back to its window', () => {
  const numbered = (n: number) => Array.from({ length: n }, (_, i) => live({ kind: 'assistant', storedSeq: i + 1, text: `L${i + 1}` }))

  it('cuts nothing within the window', () => {
    expect(trimWindow(numbered(50), LEFT_ROWS)).toBeNull()
  })

  it('keeps the last fifty rows and moves the cursor to the first of them', () => {
    const cut = trimWindow(numbered(80), LEFT_ROWS)!
    expect(cut.items.map(text)).toEqual(numbered(80).slice(30).map(text))
    expect(cut.oldestSeq).toBe(31)
  })

  it('never starts the window on an unnumbered row, which has no number to read back from', () => {
    const items = numbered(60)
    items[10] = live({ kind: 'image', readable: true })
    const cut = trimWindow(items, LEFT_ROWS)!
    expect(cut.oldestSeq).toBe(12)
    expect(cut.items[0]!.storedSeq).toBe(12)
    expect(cut.items).toHaveLength(49)
  })

  it('cuts nothing when no row in the window has a number, since nothing could read the cut part back', () => {
    const items = Array.from({ length: 60 }, () => live({ kind: 'assistant', text: 'unnumbered' }))
    expect(trimWindow(items, LEFT_ROWS)).toBeNull()
  })

  it('counts a run that folds into one line as one row of a conversation on screen, and a call with a view of its own as another', () => {
    const calls = Array.from({ length: 200 }, (_, i) => live({ kind: 'tool', storedSeq: i + 1, callId: `c${i + 1}`, tool: 'Read', title: `L${i + 1}` }))
    const said = (n: number) => Array.from({ length: n }, (_, i) => live({ kind: 'assistant', storedSeq: 201 + i, text: `L${201 + i}` }))
    const none = { hasView: () => false, withPerson: () => false }
    const shown = shownRows({ ...none, hasView: (id) => id === 'c100' })
    expect(trimWindow([...calls, ...said(147)], shown)).toBeNull()
    expect(trimWindow([...calls, ...said(148)], shown)).toMatchObject({ oldestSeq: 249 })
    expect(trimWindow([...calls, ...said(149)], shownRows(none))).toBeNull()
    expect(trimWindow([...said(151), ...calls], shownRows(none))!.items).toHaveLength(99 + 200)
  })
})
