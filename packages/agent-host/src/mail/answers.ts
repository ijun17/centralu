import type { MailRow, MailStore, RecipientRow } from '../dev-services/store/mailbox.js'
import { MailRefused, type ReplyInput, type ReplyWire } from './port.js'
import { checkedBody, checkedChoices, kindRefusal, pickedChoice } from './rules.js'

/*
 * Which ask an answer ends, and what ends with it (docs/plans/mail-kinds.md §2.2 rules 1 and 3), read over the stored `reply_to` chain.
 * Local and remote replies both read it here, on the caller's host, where the caller's own rows and its copies are.
 */

type Records = Pick<MailStore, 'messages'>

/** An ask `reader` was sent and has not answered or handled: today's "owed" (`MailReplies.owedBy`) */
export const owes = (row: RecipientRow | undefined): boolean => row !== undefined && row.settled === null && row.answerId === null

/** Whether `reader` may end its row of `ask` with an answer: owed, or marked `done`, since a late answer is still the answer */
const answerable = (row: RecipientRow): boolean => owes(row) || row.settled === 'done'

/** The mails from `m` up its `reply_to` chain, `m` first; a chain is a tree's path, the guard only stops a damaged store */
function* upFrom(records: Records, m: MailRow | undefined): Generator<MailRow> {
  const seen = new Set<string>()
  for (let at = m; at && !seen.has(at.id); at = at.replyTo === null ? undefined : records.messages.message(at.replyTo)) {
    seen.add(at.id)
    yield at
  }
}

/** The mails above `m` on its `reply_to` chain, its parent first */
const above = (records: Records, m: MailRow): Generator<MailRow> => upFrom(records, m.replyTo === null ? undefined : records.messages.message(m.replyTo))

/**
 * The ask an answer to `mailId` from `reader` goes to (rule 1): the first ask up the chain that `reader` was sent. `ends`: whether its
 * row may still be ended by it. Null when the chain holds no ask `reader` was sent
 */
export function answerTarget(records: Records, reader: string, target: MailRow): { ask: MailRow; row: RecipientRow; ends: boolean } | null {
  for (const m of upFrom(records, target)) {
    if (!m.needsReply) continue
    const row = records.messages.recipient(m.id, reader)
    if (row) return { ask: m, row, ends: answerable(row) }
  }
  return null
}

/** A reply as it is said: for an answer, the ask the walk ends (null: it goes as a note) and the choice it picks there (`facts`); its words; its fields */
export type Said = { ends: MailRow | null; text: string; facts: { choice?: { n: number; text: string } }; wire: ReplyWire }

/** What a reply of `input.kind` from `from` to mail `target` says (§2.2), refused when its kind does not take what it carries (§1.4); an answer's words are its choice's when it gives none */
export function said(records: Records, from: string, target: MailRow, input: ReplyInput): Said {
  const wrong = kindRefusal(input.kind, input)
  if (wrong) throw new MailRefused(wrong)
  const asks = input.kind === 'ask'
  if (input.kind !== 'answer') {
    const offered = asks ? checkedChoices(input.choices) : null
    const choices = offered ? { choices: offered } : {}
    return { ends: null, text: checkedBody(input.text ?? ''), facts: {}, wire: { needsReply: asks, replyTo: target.id, ends: false, ...choices } }
  }
  const walked = answerTarget(records, from, target)
  const picked = pickedChoice(walked?.ask, target.id, input.choice)
  const text = checkedBody(input.text?.trim() ? input.text : (picked?.text ?? ''))
  const ends = walked?.ends ? walked.ask : null
  const choice = picked && ends ? picked : undefined
  return { ends, text, facts: choice ? { choice } : {}, wire: { needsReply: false, replyTo: ends?.id ?? target.id, ends: ends !== null, ...(choice ? { choice: choice.n } : {}) } }
}

/**
 * `answerer`'s own open asks under ask `ended` (rule 3): walking up from each reaches `ended` without first meeting another ask the
 * answerer still owes, so a question about a still-open follow-up is kept
 */
export function asksUnder(records: Records, answerer: string, ended: string): MailRow[] {
  return records.messages.search({ unansweredFrom: answerer }).filter((q) => {
    for (const m of above(records, q)) {
      if (m.id === ended) return true
      if (m.needsReply && owes(records.messages.recipient(m.id, answerer))) return false
    }
    return false
  })
}

/** Whether mail `m` was said under mail `over`: its `reply_to` chain reaches it */
export function isUnder(records: Records, m: MailRow, over: string): boolean {
  for (const x of above(records, m)) if (x.id === over) return true
  return false
}

/** The ask above mail `target` that `reader` still owes, which an ask it sends under it leaves its own (§1.3) */
export function owedAbove(records: Records, reader: string, target: MailRow): MailRow | null {
  const walked = answerTarget(records, reader, target)
  return walked && owes(walked.row) ? walked.ask : null
}

/** The oldest ask `reader` still owes `other`, in the conversation `rootId` when given: the "still owes" sentence (§1.3) */
export function stillOwed(records: Pick<MailStore, 'messages' | 'replies'>, reader: string, other: string, rootId?: string): MailRow | null {
  for (const row of records.replies.owedBy(reader)) {
    const m = records.messages.message(row.messageId)
    if (m && m.sender === other && (rootId === undefined || m.rootId === rootId)) return m
  }
  return null
}
