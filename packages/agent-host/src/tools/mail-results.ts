import { isPerson } from '../kernel/address.js'
import { call, FILL } from '../kernel/call-shape.js'
import type { MailView, Owing, Replied, ReplyKind } from '../mail/port.js'
import { others, sessionNamed, type ToolContext } from './context.js'
import { partyText, quotedFirstLine } from './mail-reading.js'

export function readableId(ctx: ToolContext, address: string, ops: MailView): string | null {
  const id = ops.party(address)?.id
  return id && sessionNamed(ctx, id, others(ctx)).ok ? id : null
}

export function sentText(sent: { id: string; to: string } & Owing, kind: 'ask' | 'note', note: string | undefined, ops: MailView, readable: string | null): string {
  const asks = kind === 'ask'
  const to = partyText(sent.to, ops)
  const head = note
    ? `Sent to ${to} as ${sent.id}: ${note}${asks ? ' You are woken when it answers.' : ' It needs no answer.'}`
    : asks
      ? `Sent to ${to} as ${sent.id}. You are woken when it answers; meanwhile do other work or end your turn.${readable ? ` To see how it is going without interrupting it: ${call('sessions', 'read', { sessionId: readable })}.` : ''}`
      : `Sent to ${to} as ${sent.id}, a note. It needs no answer.`
  const owes = sent.owed
    ? ` You still owe it the answer to ${sent.owed.id} ${quotedFirstLine(sent.owed)}: the result goes there as ${call('mail', 'reply', { mailId: sent.owed.id, kind: 'answer', text: FILL })}, a question about it with kind: "ask".`
    : ''
  return head + owes + toPerson(sent, asks)
}

export function replied(r: Replied & Owing, kind: ReplyKind, ops: MailView): string {
  const to = partyText(r.to, ops)
  const owes = r.owed ? ` ${r.owed.id} ${quotedFirstLine(r.owed)} still waits for your answer.` : ''
  if (kind === 'ask') {
    const above = r.owed ? ` ${r.owed.id} stays yours to answer; no reminder of it comes while this waits.` : ''
    return `Asked ${to} as ${r.id}. You are woken when it answers; meanwhile do other work or end your turn.${above}`
  }
  if (kind === 'note' && r.later) return `Sent to ${to} as ${r.id}: ${r.answers.id} will be answered later, by about ${r.later.clock}; no reminder until then.`
  if (kind === 'note') return `Sent to ${to} as ${r.id}, a note. It needs no answer.${owes}`
  if (!r.ended) return `Sent to ${to} as ${r.id}, a note: nothing there waited for your answer.${owes}`
  const withdrawn = r.withdrawn.length ? ` Withdrawn with it: ${r.withdrawn.map((q) => `your ${q.id} ${quotedFirstLine(q)}`).join(', ')}.` : ''
  return `Answered ${r.ended.id} ${quotedFirstLine(r.ended)} from ${partyText(r.ended.sender, ops)} as ${r.id}: it no longer waits on you.${withdrawn}${owes}`
}

export function toPerson(sent: { id: string; to: string }, asks: boolean): string {
  if (!isPerson(sent.to)) return ''
  return ` The person reads it as Markdown. The person sees this mail in full in this conversation and can answer it there. Do not say it again in your reply: add only what the mail does not say, or end with one short line.${asks ? ` If they answer with a message of their own instead of a reply to this mail, close it: ${call('mail', 'handled', { mailId: sent.id })}.` : ''}`
}

