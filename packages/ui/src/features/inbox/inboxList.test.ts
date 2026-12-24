import { describe, expect, it } from 'vitest'
import type { InboxItem } from '@cc/core'
import type { MailItem } from '@cc/protocol/client'
import { inFlightKey } from '../../store/sessions/answers.js'
import { answersRow, arrangeInbox, CURSOR_START, doneByKey, keyMailOf, lineKey, mailChains, openedLeft, paneShows, settleCursor, type InboxRow } from './inboxList.js'

const person = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
const party = { address: 'session:h/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }
const session = (id: string, waitingSince: number): InboxItem => ({ id, projectId: 'p', name: id, state: 'error', waitingSince, lastSeq: 1, lastReadSeq: 0, unread: true })
const ids = (rows: readonly InboxRow[]) => rows.map((r) => r.mail.id)
const mail = (id: string): MailItem =>
  ({ id, sender: party, to: person, body: 'Which?', replyTo: null, choice: null, createdAt: 0, unread: true, needsReply: true, answered: false, chainSize: 1 })

describe('the inbox list (#2213)', () => {
  it('puts each mail that waits on the person’s reply first, as the host orders them, then the sessions in their order (#2229)', () => {
    const rows = arrangeInbox([session('s-new', 900), session('s-old', 100)], { waiting: [mail('m-new'), mail('m-old')] }, 0)
    expect(ids(rows)).toEqual(['m-new', 'm-old', 's-new', 's-old'])
  })

  it('names a line by what an answer from here names: its request, else its session or mail (#3094)', () => {
    const asks: InboxItem = { ...session('a', 900), pendingApproval: { requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/' } } }
    const rows = arrangeInbox([asks, session('b', 100)], { waiting: [mail('m')] }, 0)
    expect(rows.map(lineKey)).toEqual([inFlightKey('a', 'r1'), 'm', 'b'])
  })

  it('the cursor opens on the top row, steps over mail rows, and a closed list resets it', () => {
    const rows = arrangeInbox([session('a', 900), session('b', 100)], { waiting: [mail('m')] }, 0)
    expect(ids(rows)).toEqual(['m', 'a', 'b'])
    expect(settleCursor(ids(rows), CURSOR_START, true)).toEqual({ key: 'm', row: 0 })
    const onMail = { key: 'm', row: 0 }
    expect(settleCursor(ids(rows), onMail, true)).toBe(onMail)
    expect(settleCursor(ids(rows), onMail, false)).toBe(CURSOR_START)
    expect(settleCursor([], onMail, true)).toBe(CURSOR_START)
  })

  it('the cursor follows its row as rows arrive above it, and a row that is done hands it to the row now at its place', () => {
    const at = (rows: ReturnType<typeof arrangeInbox>, cursor: { key: string | null; row: number }) => settleCursor(ids(rows), cursor, true)
    const list = (...entries: [string, number][]) => arrangeInbox(entries.map(([id, t]) => session(id, t)), null, 0)
    let cursor = at(list(['k', 500], ['y', 100]), CURSOR_START)
    expect(cursor).toEqual({ key: 'k', row: 0 })
    cursor = at(list(['x', 900], ['k', 500], ['y', 100]), cursor)
    expect(cursor).toEqual({ key: 'k', row: 1 })
    cursor = at(list(['x', 900], ['y', 100]), cursor)
    expect(cursor).toEqual({ key: 'y', row: 1 })
    expect(at(list(['x', 900], ['k', 500], ['y', 100]), cursor)).toEqual({ key: 'y', row: 2 })
    expect(at(list(['x', 900]), { key: 'y', row: 1 })).toEqual({ key: 'x', row: 0 })
  })

  it('what waits on the answer comes first, each group newest first: an approval newer than a mail goes above it, a proposal too, and an error newer than the mail stays below (owner, 2026-12-22)', () => {
    const approval: InboxItem = { ...session('ask', 500), state: 'waiting_approval' }
    const proposal: InboxItem = { ...session('prop', 950), state: 'waiting_approval', proposal: { kind: 'mcp', name: 'x' } }
    const rows = arrangeInbox([session('failed', 900), approval, proposal, session('old', 100)], { waiting: [{ ...mail('m'), createdAt: 300 }] }, 0)
    expect(ids(rows)).toEqual(['prop', 'ask', 'm', 'failed', 'old'])
    expect(rows.map(answersRow)).toEqual([true, true, true, false, false])
  })

  it('with no mailbox yet, only the sessions', () => {
    expect(ids(arrangeInbox([session('a', 1)], null, 0))).toEqual(['a'])
  })
})

describe('what D marks done, for the key and the header hint alike (#2887)', () => {
  it('the highlighted row of a stop, an error or a new app; no row, a person’s mail or an approval is nothing', () => {
    const row = (about: InboxItem): InboxRow => ({ mail: mail(about.id), about })
    const stopped: InboxItem = { ...session('a', 1), state: 'idle', interruption: { reason: 'quit', at: 1 } }
    const failed = session('b', 1)
    const app: InboxItem = { ...session('app', 1), state: 'waiting_input', arrival: { key: 'p/a', projectId: 'p', appId: 'a', title: 'A', asks: [], at: 1 } }
    for (const about of [stopped, failed, app]) expect(doneByKey(row(about))).toBe(about)
    expect(doneByKey(undefined)).toBeUndefined()
    expect(doneByKey({ mail: mail('m') })).toBeUndefined()
    expect(doneByKey(row({ ...session('c', 1), state: 'waiting_approval' }))).toBeUndefined()
  })
})

describe('the pane after the mail opened from its row has gone (B17)', () => {
  const rows = arrangeInbox([session('s1', 1)], { waiting: [mail('m-next')] }, 0)
  it('a mail opened from its row that is no longer listed has left; one still listed, or opened elsewhere, has not', () => {
    expect(openedLeft('m-done', 'm-done', rows)).toBe(true)
    expect(openedLeft('m-next', 'm-next', rows)).toBe(false)
    expect(openedLeft('m-old', 'm-done', rows)).toBe(false)
    expect(openedLeft(undefined, 'm-done', rows)).toBe(false)
  })
})

describe('the mail the number keys pick on (#2229, B17)', () => {
  it('the mail the pane shows while it waits, and none with no pane: a row has no choices on screen', () => {
    expect(keyMailOf({ mail: mail('m-shown'), thread: [] })?.id).toBe('m-shown')
    expect(keyMailOf({ mail: { ...mail('m-shown'), needsReply: false }, thread: [] })).toBeNull()
    expect(keyMailOf(null)).toBeNull()
  })
})

describe('All mail by reply chain (#2817)', () => {
  const m = (id: string, rootId: string, more: Partial<MailItem> = {}): MailItem => ({ ...mail(id), rootId, needsReply: false, unread: false, ...more })

  it('lists one row per chain at its latest mail, ordered by it, with its size, unread while any mail of it is, and the mail of it waiting on the person', () => {
    const feed = [m('a3', 'a1', { chainSize: 4 }), m('b2', 'b1', { chainSize: 2 }), m('a2', 'a1', { chainSize: 4, unread: true, needsReply: true }), m('b1', 'b1', { chainSize: 2 }), { ...mail('old'), rootId: undefined, unread: false, needsReply: false }]
    const rows = mailChains(feed)
    expect(rows.map((r) => [r.latest.id, r.size, r.unread, r.waits?.id ?? null])).toEqual([
      ['a3', 4, true, 'a2'],
      ['b2', 2, false, null],
      ['old', 1, false, null],
    ])
  })

  it('says the mail of a chain waiting on the person from the waiting list, though it is on a page not loaded yet', () => {
    const older = m('a1', 'a1', { chainSize: 3, needsReply: true })
    const rows = mailChains([m('a3', 'a1', { chainSize: 3 })], [older])
    expect(rows.map((r) => [r.latest.id, r.waits?.id])).toEqual([['a3', 'a1']])
  })

  it('counts at least the mails loaded, when the host gives no size (an older host)', () => {
    const rows = mailChains([m('a2', 'a1', { chainSize: 1 }), m('a1', 'a1', { chainSize: 1 })])
    expect(rows.map((r) => r.size)).toEqual([2])
  })

  it('opens the chain whole in the pane; an older host, which sends none, shows the mail and its replies', () => {
    const one = mail('x')
    const reply = { ...mail('y'), replyTo: 'x' }
    expect(paneShows({ mail: one, answers: null, replies: [reply], chain: [mail('w'), one, reply] }, undefined)).toMatchObject({ thread: [{ id: 'w' }, { id: 'x' }, { id: 'y' }] })
    expect(paneShows({ mail: one, answers: null, replies: [reply], chain: [] }, undefined)).toMatchObject({ thread: [{ id: 'x' }, { id: 'y' }] })
  })
})
