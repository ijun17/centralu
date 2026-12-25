import { describe, expect, it } from 'vitest'
import { linkedReportName, type NormalizedEvent, type StoredMessage } from '@cc/protocol/client'
import { GAP_ROW } from '../../../store/historyGap.js'
import type { ChatItem } from '../../../store/store.js'
import { appendChat, messagesToChat, type NoticeLine } from '../../../store/transcript.js'
import { answerEnds, bubbleOf, dayBreaks, joinsNext, lastAnswer, reportLinks } from './answerBubble.js'
import { foldRuns } from './foldRuns.js'
import { withoutSentCalls } from './sentCalls.js'

let key = 0
const user = (at?: number): ChatItem => ({ kind: 'user', seq: ++key, text: 'ask', ...(at === undefined ? {} : { at }) })
const said = (at?: number): ChatItem => ({ kind: 'assistant', seq: ++key, text: 'answer', ...(at === undefined ? {} : { at }) })
const thought = (): ChatItem => ({ kind: 'reasoning', seq: ++key, text: 'thinking' })
const call = (at?: number): ChatItem => ({ kind: 'tool', seq: ++key, tool: 'Bash', title: 'ls', ...(at === undefined ? {} : { at }) })
const image = (): ChatItem => ({ kind: 'image', seq: ++key, readable: true })
const mark = (): ChatItem => ({ kind: 'mark', seq: ++key, text: 'compacted', mark: 'compaction' })

const line = (label: string, notice: Partial<NoticeLine> = {}): ChatItem => ({ kind: 'mark', seq: ++key, text: label, mark: 'notice', notice: { head: `Centralu · ${label}`, from: 'Centralu', body: label, ...notice } })
const mail = (notice: Partial<NoticeLine> = {}): ChatItem => line('mail', { mail: true, ...notice })
const step = (): ChatItem => line('next step after compaction')
const report = (id: string) => `/x/reports/2026-12-24-${id}/index.html`
const linking = (id: string, at?: number, ...more: string[]): ChatItem => ({ ...said(at), text: [id, ...more].map(report).join(' ') }) as ChatItem
const under = (chat: ChatItem[], workingSince: number | null = null) =>
  Object.fromEntries([...reportLinks(chat, workingSince, chat)].map(([i, written]) => [i, written.map((w) => linkedReportName(w)?.slice(11))]))

const ends = (chat: ChatItem[]) => [...answerEnds(chat, chat)]

const parts = (chat: ChatItem[]) => chat.map((_, i) => bubbleOf(chat, i))

describe('bubbleOf', () => {
  it('draws a lone answer row as a whole bubble, and nothing else as one', () => {
    expect(parts([user(), said()])).toEqual([null, 'solo'])
    expect(parts([call(), thought(), image(), mark()])).toEqual([null, null, null, null])
  })

  it('joins answer rows in a row into one bubble: first, the ones between, last', () => {
    expect(parts([user(), said(), said(), said(), user()])).toEqual([null, 'first', 'mid', 'last', null])
    expect(parts([said(), said()])).toEqual(['first', 'last'])
  })

  it('splits the bubble at a tool call, a reasoning summary, an image or a marker', () => {
    for (const between of [call(), thought(), image(), mark()]) {
      expect(parts([said(), between, said()])).toEqual(['solo', null, 'solo'])
    }
  })

  it('lets no gap stand inside a bubble: only its first and middle pieces run on', () => {
    expect(['solo', 'first', 'mid', 'last', null].map((p) => joinsNext(p as never))).toEqual([false, true, true, false, false])
  })
})

describe('rows on two sides of messages that are not loaded (#3125)', () => {
  it('are two bubbles of two answers, and the last answer starts below', () => {
    const chat = [user(), said(1), call(), GAP_ROW, call(), said(2)]
    expect(parts([said(), GAP_ROW, said()])).toEqual(['solo', null, 'solo'])
    expect(ends(chat)).toEqual([1, 5])
    expect(lastAnswer([said(), GAP_ROW, said()])).toMatchObject({ from: 2 })
  })

  it('fold on their own', () => {
    const facts = { hasView: () => false, withPerson: () => false }
    expect(foldRuns([call(), call(), GAP_ROW, call()], facts).runs).toMatchObject([{ first: 0, last: 1 }, { first: 3, last: 3 }])
  })
})

describe('reportLinks', () => {
  it('leave out only the bubble a running turn still writes: a row after it or the end of the turn finishes it (#3093)', () => {
    const answer = [user(), linking('a'), user(), linking('b')]
    expect(under(answer, 1)).toEqual({ 1: ['a'] })
    for (const after of [call(), thought(), image(), line('mail', { mail: true }), user()]) {
      expect(under([...answer, after], 1)).toEqual({ 1: ['a'], 3: ['b'] })
      expect(under([...answer, after, linking('c'), said()], 1)).toEqual({ 1: ['a'], 3: ['b'] })
      expect(under([...answer, after, linking('c'), said()])).toEqual({ 1: ['a'], 3: ['b'], 6: ['c'] })
    }
    expect(under(answer)).toEqual({ 1: ['a'], 3: ['b'] })
  })

  it('stand under the last finished bubble while the turn links the report again, and move only once that bubble is finished (#3093)', () => {
    const answer = [user(), linking('a'), call(), linking('a')]
    expect(under(answer, 1)).toEqual({ 1: ['a'] })
    expect(under([...answer, call()], 1)).toEqual({ 3: ['a'] })
    expect(under(answer)).toEqual({ 3: ['a'] })
  })

  it('keep the finished reply while a turn that a person, mail or a compaction started runs, before and after its first words (#3065)', () => {
    for (const start of [[user()], [mail()], [mark(), step()], [mark(), mail()]]) {
      for (const soFar of [[], [call()], [thought(), said()], [linking('b')]]) {
        expect(under([user(), linking('a'), ...start, ...soFar], 1)).toEqual({ 1: ['a'] })
      }
    }
  })

  it('keep the finished reply from the start of the next turn, before any row of it is there', () => {
    expect(under([user(), linking('a', 5)], 10)).toEqual({ 1: ['a'] })
    expect(under([user(), linking('a', 10)], 10)).toEqual({})
  })

  it('stand under the last bubble that links the report, once in one answer, and again in the next answer', () => {
    expect(under([user(), linking('a', 1, 'b'), call(), linking('a'), said(), call(), said(), mail(), linking('a')])).toEqual({ 1: ['b'], 4: ['a'], 8: ['a'] })
  })

  it('take in every way one answer wrote a report, so that one which leads nowhere hides none', () => {
    const short = 'reports/2026-12-24-a/index.html'
    const chat = [user(), linking('a'), call(), { ...said(), text: short } as ChatItem]
    expect([...reportLinks(chat, null, chat)]).toEqual([[3, [report('a'), short]]])
  })

  it('stand in the order the last bubble names them, also when it names one of them in another way', () => {
    const chat = [user(), linking('a'), call(), { ...said(), text: `reports/2026-12-24-a/index.html ${report('b')}` } as ChatItem]
    expect(under(chat)).toEqual({ 3: ['a', 'a', 'b'] })
  })

  it('count a line in the middle of a turn into the answer: after a call, inside a message, a sent mail or a line of the tool', () => {
    const half = (id: string): ChatItem => ({ ...linking(id), messageId: 'm1' }) as ChatItem
    for (const middle of [[linking('a'), call(), mail()], [linking('a'), call(), mark()], [half('a'), mail()], [linking('a'), mail({ sent: true })], [linking('a'), mail({ from: 'Codex' })]]) {
      const answer = [user(), ...middle, half('a')]
      expect(under(answer, 1)).toEqual({ 1: ['a'] })
      expect(under(answer)).toEqual({ [answer.length - 1]: ['a'] })
      expect(ends(answer)).toEqual([answer.length - 1])
    }
  })
})

describe('the end of an answer, live and read again from the store (#3065)', () => {
  const base = { sessionId: 's' }
  const words = (seq: number, messageId: string, text: string): NormalizedEvent => ({ ...base, type: 'message_delta', role: 'assistant', seq, messageId, text })
  const mailLine = (seq: number): NormalizedEvent => ({ ...base, type: 'notice', seq, level: 'info', from: 'Centralu', label: 'mail', text: '✉ note' })
  const both = (events: NormalizedEvent[]) => [
    events.reduce<ChatItem[]>(appendChat, []),
    messagesToChat(events.map((e, i): StoredMessage => ({ sessionId: 's', seq: i + 1, role: e.type === 'message_delta' ? 'assistant' : 'system', kind: e.type === 'message_delta' ? 'text' : 'marker', payload: e, ts: i }))),
  ]

  it('is at a mail line after a whole message, and not at one that came inside a message', () => {
    for (const chat of both([words(1, 'm1', report('a')), mailLine(2), words(3, 'm2', 'on it')])) {
      expect(under(chat, 0)).toEqual({ 0: ['a'] })
      expect(ends(chat)).toEqual([0, 2])
    }
    for (const chat of both([words(1, 'm1', report('a')), mailLine(2), words(3, 'm1', 'and more')])) {
      expect(under(chat, 0)).toEqual({ 0: ['a'] })
      expect(ends(chat)).toEqual([2])
    }
  })
})

describe('mail read after a mail the agent sent, whose call the conversation does not show', () => {
  const sending = (): ChatItem => ({ kind: 'tool', seq: ++key, tool: 'mcp__centralu__mail', title: 'mail', result: 'Sent to Parser (s1) as hub.m_1, a note. It needs no answer.', ok: true })
  const sent = (): ChatItem => mail({ sent: true, delivered: [{ messageId: 'hub.m_1' }] })

  it('ends no answer in the middle of the turn, in the conversation as in the Inbox', () => {
    const whole = [user(), linking('a', 1), sending(), sent(), mail(), linking('a', 2)]
    const shown = withoutSentCalls(whole)
    expect(shown).toHaveLength(whole.length - 1)
    expect(ends(whole)).toEqual([5])
    expect([...answerEnds(whole, shown)]).toEqual([4])
    expect([...reportLinks(whole, null, shown).keys()]).toEqual([4])
    expect([...reportLinks(whole, 0, shown).keys()]).toEqual([1])
  })
})

describe('answerEnds', () => {
  it('marks the last answer bubble before the person speaks again, once per answer', () => {
    const chat = [user(), said(), call(), said(), call(), said(), user(), said(), said()]
    expect(ends(chat).sort((a, b) => a - b)).toEqual([5, 8])
  })

  it('marks no row in an answer that said nothing in words, and the last bubble when tool calls follow it', () => {
    expect(ends([user(), call(), call()])).toEqual([])
    expect(ends([user(), said(), call(), thought()])).toEqual([1])
  })
})

describe('answerEnds after a line that starts a turn (#3065)', () => {
  it('keeps the time under the finished reply and gives the next answer its own', () => {
    for (const start of [[mail()], [mark(), step()]]) {
      const chat = [user(), said(), ...start, call(), said()]
      expect(ends(chat.slice(0, -1))).toEqual([1])
      expect(ends(chat)).toEqual([1, chat.length - 1])
    }
  })
})

describe('dayBreaks', () => {
  const day = (d: number, h = 12) => new Date(2026, 9, d, h, 0).getTime()

  it('names the day where the conversation begins and where each new day begins', () => {
    const chat = [user(day(17, 9)), said(day(17, 23)), user(day(18, 0)), call(day(18, 1)), said(day(20))]
    expect([...dayBreaks(chat)]).toEqual([
      [0, 'Saturday, October 17, 2026'],
      [2, 'Sunday, October 18, 2026'],
      [4, 'Tuesday, October 20, 2026'],
    ])
  })

  it('never starts a day on a row with no time, and reads the day on from the last time before it', () => {
    const chat = [said(), user(day(18)), mark(), said(day(18, 15)), thought(), user(day(19))]
    expect([...dayBreaks(chat)]).toEqual([
      [1, 'Sunday, October 18, 2026'],
      [5, 'Monday, October 19, 2026'],
    ])
  })

  it('draws no divider in a conversation with no times', () => {
    expect(dayBreaks([user(), said(), call()]).size).toBe(0)
  })
})

describe('lastAnswer (the Inbox pane of a finished turn, #2728)', () => {
  it('is the last bubble: its rows together, not the bubble a tool call split off before it, nor the call', () => {
    const before = said()
    const a = said()
    const b = said()
    expect(lastAnswer([user(), before, call(), a, b]).rows).toEqual([a, b])
  })

  it('is the last bubble when the turn ended on a call after it', () => {
    const a = said()
    expect(lastAnswer([user(), a, call(), thought()]).rows).toEqual([a])
  })

  it('is none when the turn said nothing in words since the person spoke, though an earlier turn did', () => {
    expect(lastAnswer([user(), said(), user(), call()]).rows).toEqual([])
    expect(lastAnswer([user()]).rows).toEqual([])
    expect(lastAnswer([]).rows).toEqual([])
  })

  it('stays the finished reply while a turn that mail or a compaction started has not begun, and is that turn\'s own words after (#3065)', () => {
    const a = said()
    const b = said()
    for (const start of [[mail()], [mark()], [mark(), step()]]) {
      expect(lastAnswer([user(), a, ...start])).toEqual({ rows: [a], from: 1 })
      expect(lastAnswer([user(), a, ...start, call()]).rows).toEqual([])
      expect(lastAnswer([user(), a, ...start, call(), b]).rows).toEqual([b])
    }
  })
})
