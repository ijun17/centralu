import { describe, expect, it } from 'vitest'
import type { InboxItem } from '@cc/core'
import type { MailItem } from '@cc/protocol/client'
import { answersRow, arrangeInbox, CURSOR_START, keyMailOf, openedLeft, rowKeyOf, settleCursor } from './inboxList.js'

const person = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
const party = { address: 'session:h/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }
const session = (id: string, waitingSince: number | null): InboxItem =>
  ({ id, projectId: 'p', name: id, state: 'waiting_input', waitingSince, lastSeq: 1, lastReadSeq: 0, unread: true, waitingMs: 0 })
const mail = (id: string): MailItem =>
  ({ id, sender: party, to: person, body: 'Which?', replyTo: null, choice: null, createdAt: 0, unread: true, needsReply: true, answered: false })

describe('the inbox list (design §8, #2213)', () => {
  it('puts each mail that waits on the person’s reply first, as the host orders them, then the sessions in their order (#2229)', () => {
    const rows = arrangeInbox([session('s-new', 900), session('s-old', 100)], { waiting: [mail('m-new'), mail('m-old')] })
    expect(rows.map(rowKeyOf)).toEqual(['mail:m-new', 'mail:m-old', 's-new', 's-old'])
  })

  // The cursor walks the one list: a mail is a stop of its own
  it('the cursor opens on the top row, steps over mail rows, and a closed list resets it', () => {
    const rows = arrangeInbox([session('a', 900), session('b', 100)], { waiting: [mail('m')] })
    expect(rows.map(rowKeyOf)).toEqual(['mail:m', 'a', 'b'])
    expect(settleCursor(rows.map(rowKeyOf), CURSOR_START, true)).toEqual({ key: 'mail:m', row: 0 })
    const onMail = { key: 'mail:m', row: 0 }
    expect(settleCursor(rows.map(rowKeyOf), onMail, true)).toBe(onMail)
    expect(settleCursor(rows.map(rowKeyOf), onMail, false)).toBe(CURSOR_START)
    expect(settleCursor([], onMail, true)).toBe(CURSOR_START)
  })

  // A stale row number: a row arrives above the cursor, then the cursor's own row is done
  it('the cursor follows its row as rows arrive above it, and a row that is done hands it to the row now at its place', () => {
    const at = (rows: ReturnType<typeof arrangeInbox>, cursor: { key: string | null; row: number }) => settleCursor(rows.map(rowKeyOf), cursor, true)
    const list = (...ids: [string, number][]) => arrangeInbox(ids.map(([id, t]) => session(id, t)), null)
    let cursor = at(list(['k', 500], ['y', 100]), CURSOR_START)
    expect(cursor).toEqual({ key: 'k', row: 0 })
    // A wait arrived on top: K is row 1 now, and the cursor's place is kept up to date, not left at 0
    cursor = at(list(['x', 900], ['k', 500], ['y', 100]), cursor)
    expect(cursor).toEqual({ key: 'k', row: 1 })
    // K is done: the row at K's place (Y), not the new top row
    cursor = at(list(['x', 900], ['y', 100]), cursor)
    expect(cursor).toEqual({ key: 'y', row: 1 })
    // K came back: the cursor does not jump to it
    expect(at(list(['x', 900], ['k', 500], ['y', 100]), cursor)).toEqual({ key: 'y', row: 2 })
    // The last row done: the cursor is kept on the last row
    expect(at(list(['x', 900]), { key: 'y', row: 1 })).toEqual({ key: 'x', row: 0 })
  })

  it('what waits on the answer comes first, each group newest first: an approval newer than a mail goes above it, a finished turn newer than both stays below (owner, 2026-12-07)', () => {
    const approval: InboxItem = { ...session('ask', 500), state: 'waiting_approval' }
    const proposal: InboxItem = { ...session('prop', 950), state: 'waiting_approval', proposal: { kind: 'mcp', name: 'x' } }
    const rows = arrangeInbox([session('done', 900), approval, proposal, session('old', 100)], { waiting: [{ ...mail('m'), createdAt: 300 }] })
    expect(rows.map(rowKeyOf)).toEqual(['ask', 'mail:m', 'prop', 'done', 'old'])
    expect(rows.map(answersRow)).toEqual([true, true, false, false, false])
  })

  it('with no mailbox yet, only the sessions', () => {
    expect(arrangeInbox([session('a', 1)], null).map(rowKeyOf)).toEqual(['a'])
  })
})

describe('the pane after the mail opened from its row has gone (B17)', () => {
  const rows = arrangeInbox([session('s1', 1)], { waiting: [mail('m-next')] })
  it('a mail opened from its row that is no longer listed has left; one still listed, or opened elsewhere, has not', () => {
    expect(openedLeft('m-done', 'm-done', rows)).toBe(true)
    expect(openedLeft('m-next', 'm-next', rows)).toBe(false)
    // Opened from All mail or a conversation's mail line: never a row, so it stays open
    expect(openedLeft('m-old', 'm-done', rows)).toBe(false)
    expect(openedLeft(undefined, 'm-done', rows)).toBe(false)
  })
})

describe('the mail the number keys pick on (#2229, B17)', () => {
  it('the mail the pane shows while it waits, and none with no pane: a row has no choices on screen', () => {
    expect(keyMailOf({ kind: 'mail', mail: mail('m-shown'), replies: [] })?.id).toBe('m-shown')
    expect(keyMailOf({ kind: 'mail', mail: { ...mail('m-shown'), needsReply: false }, replies: [] })).toBeNull()
    expect(keyMailOf({ kind: 'session', id: 's1' })).toBeNull()
    expect(keyMailOf(null)).toBeNull()
  })
})
