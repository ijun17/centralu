import { isPerson, parseAddress } from '../kernel/address.js'
import { call, FILL } from '../kernel/call-shape.js'
import { shortId } from '../kernel/session-ref.js'
import type { MailView, Owing, Replied, ReplyKind } from '../mail/port.js'
import { partyText, quotedFirstLine } from './mail-reading.js'

/* What the mail tool's send and reply say they did (docs/plans/mail-kinds.md §1.3) */

/** What a send did (W12; W24 with `note` for a session that was handed off), and the answer the caller still owes its reader */
export function sentText(sent: { id: string; to: string } & Owing, kind: 'ask' | 'note', note: string | undefined, ops: MailView): string {
  const asks = kind === 'ask'
  const to = partyText(sent.to, ops)
  const party = isPerson(sent.to) ? null : parseAddress(sent.to)
  const toSession = party?.kind === 'session' ? shortId(party.sessionId) : null
  const head = note
    ? `Sent to ${to} as ${sent.id}: ${note}${asks ? ' You are woken when it answers.' : ' It needs no answer.'}`
    : asks
      ? `Sent to ${to} as ${sent.id}. You are woken when it answers; meanwhile do other work or end your turn.${toSession ? ` To see how it is going without interrupting it: ${call('sessions', 'read', { sessionId: toSession })}.` : ''}`
      : `Sent to ${to} as ${sent.id}, a note. It needs no answer.`
  const owes = sent.owed
    ? ` You still owe it the answer to ${sent.owed.id} ${quotedFirstLine(sent.owed)}: the result goes there as ${call('mail', 'reply', { mailId: sent.owed.id, kind: 'answer', text: FILL })}, a question about it with kind: "ask".`
    : ''
  return head + owes + toPerson(sent, asks)
}

/** What a reply did, in the result's words (§1.3) */
export function replied(r: Replied & Owing, kind: ReplyKind, ops: MailView): string {
  const to = partyText(r.to, ops)
  const owes = r.owed ? ` ${r.owed.id} ${quotedFirstLine(r.owed)} still waits for your answer.` : ''
  if (kind === 'ask') {
    const above = r.owed ? ` ${r.owed.id} stays yours to answer; no reminder of it comes while this waits.` : ''
    return `Asked ${to} as ${r.id}. You are woken when it answers; meanwhile do other work or end your turn.${above}`
  }
  if (kind === 'note') return `Sent to ${to} as ${r.id}, a note. It needs no answer.${owes}`
  if (!r.ended) return `Sent to ${to} as ${r.id}, a note: nothing there waited for your answer.${owes}`
  const withdrawn = r.withdrawn.length ? ` Withdrawn with it: ${r.withdrawn.map((q) => `your ${q.id} ${quotedFirstLine(q)}`).join(', ')}.` : ''
  return `Answered ${r.ended.id} ${quotedFirstLine(r.ended)} from ${partyText(r.ended.sender, ops)} as ${r.id}: it no longer waits on you.${withdrawn}${owes}`
}

/** After a mail to the person (§1.3): it reads Markdown, and an ask's card is closed by its sender when they answer in the conversation */
export function toPerson(sent: { id: string; to: string }, asks: boolean): string {
  if (!isPerson(sent.to)) return ''
  return ` The person reads it as Markdown.${asks ? ` If they answer in the conversation instead of on its card, close it: ${call('mail', 'handled', { mailId: sent.id })}.` : ''}`
}

