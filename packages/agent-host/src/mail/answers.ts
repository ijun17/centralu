import type { MailLater } from '@cc/protocol'
import type { MailRow, MailStore, RecipientRow } from '../dev-services/store/mailbox.js'
import { MailRefused, type ReplyInput, type ReplyWire } from './port.js'
import { checkedBody, checkedChoices, kindRefusal, pickedChoice } from './rules.js'

type Records = Pick<MailStore, 'messages'>

export const owes = (row: RecipientRow | undefined): boolean => row !== undefined && row.settled === null && row.answerId === null

const answerable = (row: RecipientRow): boolean => owes(row) || row.settled === 'done'

function* upFrom(records: Records, m: MailRow | undefined): Generator<MailRow> {
  const seen = new Set<string>()
  for (let at = m; at && !seen.has(at.id); at = at.replyTo === null ? undefined : records.messages.message(at.replyTo)) {
    seen.add(at.id)
    yield at
  }
}

const above = (records: Records, m: MailRow): Generator<MailRow> => upFrom(records, m.replyTo === null ? undefined : records.messages.message(m.replyTo))

export function answerTarget(records: Records, reader: string, target: MailRow): { ask: MailRow; row: RecipientRow; ends: boolean } | null {
  for (const m of upFrom(records, target)) {
    if (!m.needsReply) continue
    const row = records.messages.recipient(m.id, reader)
    if (row) return { ask: m, row, ends: answerable(row) }
  }
  return null
}

export type Said = { ends: MailRow | null; text: string; facts: { choice?: { n: number; text: string }; later?: MailLater }; wire: ReplyWire }

export function said(records: Records, from: string, target: MailRow, input: ReplyInput): Said {
  const wrong = kindRefusal(input.kind, input)
  if (wrong) throw new MailRefused(wrong)
  const asks = input.kind === 'ask'
  if (input.kind !== 'answer') {
    const offered = asks ? checkedChoices(input.choices) : null
    const choices = offered ? { choices: offered } : {}
    return { ends: null, text: checkedBody(input.text ?? ''), facts: input.laterMark ? { later: input.laterMark } : {}, wire: { needsReply: asks, replyTo: target.id, ends: false, ...choices } }
  }
  const walked = answerTarget(records, from, target)
  const picked = pickedChoice(walked?.ask, target.id, input.choice)
  const text = checkedBody(input.text?.trim() ? input.text : (picked?.text ?? ''))
  const ends = walked?.ends ? walked.ask : null
  const choice = picked && ends ? picked : undefined
  return { ends, text, facts: choice ? { choice } : {}, wire: { needsReply: false, replyTo: ends?.id ?? target.id, ends: ends !== null, ...(choice ? { choice: choice.n } : {}) } }
}

export function asksUnder(records: Records, answerer: string, ended: string): MailRow[] {
  return records.messages.search({ unansweredFrom: answerer }).filter((q) => {
    for (const m of above(records, q)) {
      if (m.id === ended) return true
      if (m.needsReply && owes(records.messages.recipient(m.id, answerer))) return false
    }
    return false
  })
}

export function isUnder(records: Records, m: MailRow, over: string): boolean {
  for (const x of above(records, m)) if (x.id === over) return true
  return false
}

export function owedAbove(records: Records, reader: string, target: MailRow): MailRow | null {
  const walked = answerTarget(records, reader, target)
  return walked && owes(walked.row) ? walked.ask : null
}

export function stillOwed(records: Pick<MailStore, 'messages' | 'replies'>, reader: string, other: string, rootId?: string): MailRow | null {
  for (const row of records.replies.owedBy(reader)) {
    const m = records.messages.message(row.messageId)
    if (m && m.sender === other && (rootId === undefined || m.rootId === rootId)) return m
  }
  return null
}

export function laterOf(records: Records, askId: string, reader: string): MailLater | null {
  const marked = records.messages.repliesTo(askId).filter((m) => m.sender === reader && m.facts.later)
  const newest = marked.reduce<MailRow | null>((last, m) => (last === null || m.createdAt > last.createdAt || (m.createdAt === last.createdAt && m.id > last.id) ? m : last), null)
  return newest?.facts.later ?? null
}
