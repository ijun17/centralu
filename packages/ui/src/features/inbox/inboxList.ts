import { doneMeans, type InboxItem } from '@cc/core'
import { chainRoot, needsAnswer, type MailItem, type MailOpened } from '@cc/protocol/client'
import { inFlightKey } from '../../store/sessions/answers.js'
import { inboxLine } from '../../store/inboxLine.js'

export type InboxRow = { mail: MailItem; about?: InboxItem }

const party = (kind: 'centralu' | 'person') => ({ address: kind, kind, sessionId: null, name: null, state: null })

const mailAbout = (it: InboxItem, now: number): MailItem => ({
  id: it.id,
  sender: party('centralu'),
  to: party('person'),
  body: inboxLine(it, now),
  replyTo: null,
  choice: null,
  createdAt: it.waitingSince,
  unread: it.unread || needsAnswer(it),
  needsReply: false,
  answered: false,
  chainSize: 1,
})

export const lineKey = ({ mail, about }: InboxRow): string => {
  const card = about?.pendingApproval ?? about?.pendingQuestions?.[0]
  return about && card ? inFlightKey(about.id, card.requestId) : mail.id
}

export const doneByKey = (row: InboxRow | undefined): InboxItem | undefined => (row?.about && doneMeans(row.about) ? row.about : undefined)

export type InboxCursor = { key: string | null; row: number }

export const CURSOR_START: InboxCursor = { key: null, row: 0 }

export function settleCursor(keys: readonly string[], at: InboxCursor, open: boolean): InboxCursor {
  const first = keys[0]
  if (!open || first === undefined) return at.key === null && at.row === 0 ? at : CURSOR_START
  const found = at.key === null ? -1 : keys.indexOf(at.key)
  const row = found >= 0 ? found : Math.min(at.row, keys.length - 1)
  const key = keys[row] ?? first
  return key === at.key && row === at.row ? at : { key, row }
}

export const answersRow = (row: InboxRow): boolean => row.about === undefined || needsAnswer(row.about)

export function arrangeInbox(items: readonly InboxItem[], mail: { waiting: readonly MailItem[] } | null, now: number): InboxRow[] {
  const rows: InboxRow[] = [...(mail?.waiting ?? []).map((m) => ({ mail: m })), ...items.map((about) => ({ mail: mailAbout(about, now), about }))]
  rows.sort((a, b) => b.mail.createdAt - a.mail.createdAt)
  return [...rows.filter(answersRow), ...rows.filter((r) => !answersRow(r))]
}

export function mailPane(m: Pick<MailItem, 'sender' | 'to' | 'needsReply'>): { sessionId: string | null; reply: boolean; waits: boolean } {
  const toPerson = m.to.kind === 'person'
  return { sessionId: (toPerson ? m.sender : m.to).sessionId, reply: toPerson && m.sender.kind !== 'centralu', waits: toPerson && m.needsReply }
}

export type PaneShows = InboxRow & { thread: readonly MailItem[] }

export type ChainRow = { latest: MailItem; size: number; unread: boolean; waits: MailItem | null }

export function mailChains(feed: readonly MailItem[], waiting: readonly MailItem[] = []): ChainRow[] {
  const waits = new Map<string, MailItem>()
  for (const w of waiting) if (!waits.has(chainRoot(w))) waits.set(chainRoot(w), w)
  const rows = new Map<string, ChainRow & { loaded: number }>()
  for (const m of feed) {
    const root = chainRoot(m)
    const row = rows.get(root) ?? { latest: m, size: 0, unread: false, waits: waits.get(root) ?? null, loaded: 0 }
    row.loaded += 1
    row.size = Math.max(row.size, m.chainSize, row.loaded)
    row.unread ||= m.unread
    if (row.waits === null && m.needsReply && m.to.kind === 'person') row.waits = m
    rows.set(root, row)
  }
  return [...rows.values()].map(({ loaded: _loaded, ...row }) => row)
}

export const rowOfMail = (rows: readonly InboxRow[], id: string): number => rows.findIndex((r) => r.mail.id === id)

export const openedLeft = (openedId: string | undefined, fromList: string | null, rows: readonly InboxRow[]): boolean =>
  openedId !== undefined && openedId === fromList && rowOfMail(rows, openedId) < 0

export function paneShows(opened: MailOpened | null, row: InboxRow | undefined): PaneShows | null {
  if (opened) return { mail: opened.mail, thread: opened.chain.length > 0 ? opened.chain : [opened.mail, ...opened.replies] }
  return row ? { ...row, thread: [row.mail] } : null
}

export function keyMailOf(shown: PaneShows | null): MailItem | null {
  return shown?.mail.needsReply ? shown.mail : null
}
