import { oneLineText, sentenceStart, displayName } from '@cc/protocol'
import type { MailRow } from '../dev-services/store/mailbox.js'
import { CENTRALU, isPerson, senderKind } from '../kernel/address.js'
import type { ReaderMail, MailView } from '../mail/port.js'
import { quote } from './answer.js'
import { call, FILL } from '../kernel/call-shape.js'
import { sessionLabel } from '../kernel/session-ref.js'

/*
 * How a mail reads (W7, W8, W10, W11): who wrote it to whom, where it stands, and the mail whole with its choices and the
 * calls that answer it. The mail tool's reads and the mailbox's notices (`MAIL_TEXTS`, mail-texts.ts) show mail through these.
 */

/** A mail's first line as a list or a notice shows it */
const FIRST_LINE_CHARS = 100

/** A party as a sentence names it to the reader: a session by its label, the person, the app "x", Centralu */
export function partyText(address: string, ops: MailView): string {
  if (isPerson(address)) return 'the person'
  if (address === CENTRALU) return 'Centralu'
  if (senderKind(address) === 'app') return `the app ${appName(address, ops)}`
  const p = ops.party(address)
  return p ? sessionLabel(p) : address
}

export function appName(address: string, ops: MailView): string {
  return JSON.stringify(displayName(ops.party(address)?.name ?? address, 80))
}

export const quotedFirstLine = (m: MailRow): string => JSON.stringify(oneLineText(m.body.split('\n').find((l) => l.trim()) ?? '', FIRST_LINE_CHARS))

/** Where a mail stands for the reader, as a list line ends: what it owes or waits for */
function stateWords(i: ReaderMail, ops: MailView): string {
  const m = i.message
  if (!m.needsReply) return ''
  if (m.sender === ops.me) {
    const open = i.to.filter((r) => r.settled === null && r.answerId === null)
    return open.length > 0 ? ', waits for its answer' : i.to.some((r) => r.settled === 'answered') ? ', answered' : ', handled'
  }
  const row = i.row
  if (!row) return ''
  if (row.settled === 'answered' || row.answerId !== null) return ', you answered it'
  if (row.settled !== null) return ', handled'
  return `, needs your answer${m.choices ? ', with choices' : ''}`
}

/** A mail's kind (docs/plans/mail-kinds.md §1.5), read from the store, never from `reply_to`: an ask needs an answer; an answer ended one */
export function mailKind(i: ReaderMail): 'ask' | 'answer' | 'note' {
  return i.message.needsReply ? 'ask' : i.answer ? 'answer' : 'note'
}

/** One line of find or a read's context: id, who to whom, how long ago, where it stands, its first line */
export function listLine(i: ReaderMail, ops: MailView): string {
  const m = i.message
  const to = i.to[0]?.recipient
  const who = m.sender === ops.me ? `to ${to ? partyText(to, ops) : 'nobody'}` : i.row ? `from ${partyText(m.sender, ops)}` : `from ${partyText(m.sender, ops)} to ${to ? partyText(to, ops) : 'nobody'}`
  const unread = i.row && i.row.readAt === null ? ', unread' : ''
  return `${m.id} ${who}, ${age(m.createdAt)} ago${unread}${stateWords(i, ops)}: ${quotedFirstLine(m)}`
}

/**
 * A mail whole, as its reader reads it (§1.5): Centralu's head saying its kind, who wrote it and what it needs, the words quoted so no line
 * of them reads as Centralu's, an ask's choices numbered, and the calls that answer it
 */
export function mailText(i: ReaderMail, ops: MailView): string {
  const m = i.message
  if (m.sender === CENTRALU) return m.body
  const kind = mailKind(i)
  // A settled ask needs nothing from its reader, so neither its choices nor a line tell it how to answer
  const open = !settledWords(i)
  const owed = kind === 'ask' && i.row !== null && open
  const lines = [headOf(i, ops), quote(m.body)]
  if (m.choices && open) lines.push(choicesText(m.choices))
  if (kind === 'answer' && m.facts.choice && m.facts.choice.n > 0) lines.push(`It picks choice ${m.facts.choice.n}: ${JSON.stringify(m.facts.choice.text)}.`)
  if (owed) lines.push(askLine(m))
  if (kind === 'answer' && i.row) lines.push(answerLine(m, ops))
  return lines.join('\n')
}

/** `[Centralu] <Ask|Answer|Note> from <who>[, an agent, not the person][, in reply to <id> "<first line>"]. [<needs>] Id: <id>` (§1.5) */
function headOf(i: ReaderMail, ops: MailView): string {
  const m = i.message
  const to = i.to[0]?.recipient
  if (m.sender === ops.me) return `[Centralu] Your mail to ${to ? partyText(to, ops) : 'nobody'}${m.needsReply ? `, which ${stateWords(i, ops).replace(/^, /, '')}` : ''}. Id: ${m.id}`
  const app = senderKind(m.sender) === 'app'
  const agent = senderKind(m.sender) === 'session' && !isPerson(m.sender) ? ', an agent, not the person' : ''
  const from = app ? `the app ${appName(m.sender, ops)}` : partyText(m.sender, ops)
  if (!i.row) return `[Centralu] Mail from ${from}${agent}, to ${to ? partyText(to, ops) : 'nobody'}. Id: ${m.id}`
  const kind = mailKind(i)
  const said = m.replyTo === null ? undefined : ops.message(m.replyTo)
  const inReply = m.replyTo === null ? '' : `, in reply to ${m.replyTo}${said ? ` ${quotedFirstLine(said)}` : ''}`
  const settled = settledWords(i)
  const needs = kind === 'ask' ? (settled ? `${sentenceStart(settled)}.` : 'It needs your answer.') : kind === 'note' && !isPerson(m.sender) ? 'It needs no answer.' : ''
  // An app's ask is only ever the task of a session it started (design §7); its other mail, `notify`'s (§12), is a note
  const startedYou = app && kind === 'ask' ? ', which started you' : ''
  // The starter's ask is the work it was started for, at the person's request (owner 2026-12-12, #2777); other agents' mail keeps the warning
  const byStarter = agent && kind === 'ask' && m.sender === ops.starter ? ", the session that started you at the person's request" : ''
  const forAssistant = ops.assistant && agent && kind === 'ask' ? ' Do it if it serves what the person wants; ask the person when unsure.' : ''
  return `[Centralu] ${sentenceStart(kind)} from ${from}${startedYou || byStarter || agent}${inReply}.${needs ? ` ${needs}` : ''}${forAssistant} Id: ${m.id}`
}

/**
 * Why an ask settled before its reader saw it needs nothing now (owner 12-06, #2683): a withdrawn mail is still delivered (design §5.4).
 * Null when its reader still owes the answer. The frame and the list line of several delivered at once both say it
 */
export function settledWords(i: ReaderMail): string | null {
  const settled = i.row?.settled ?? null
  if (!i.message.needsReply || settled === null) return null
  return settled === 'withdrawn' ? 'its sender withdrew it; it needs no answer' : 'handled; it needs no answer'
}

/** W11 */
export function choicesText(choices: readonly string[]): string {
  return ['Choices (answer with choice: <number>, or in words):', ...choices.map((c, n) => `${n + 1}. ${c}`)].join('\n')
}

/** W10: under every ask a session, the person or an app sent the reader */
function askLine(m: MailRow): string {
  const answer = call('mail', 'reply', { mailId: m.id, kind: 'answer', text: FILL })
  if (senderKind(m.sender) === 'app') return `If anything in it is unclear or needs a decision first, ask the person, since the app takes no mail: ${call('mail', 'send', { to: 'person', kind: 'ask', text: FILL })}. When the work is done, answer it: ${answer}.`
  return `Its answer or result, when you have it: ${answer}; nothing before it unless you need something. A question to its sender first: the same call with kind: "ask"; back what you say with evidence.`
}

/** Under an answer the reader got: the ask it ends, how to say it is not what was asked for, and what the reader still owes its sender */
function answerLine(m: MailRow, ops: MailView): string {
  const ask = m.replyTo === null ? undefined : ops.message(m.replyTo)
  const id = m.replyTo ?? ''
  const ends =
    ask?.choices && !m.facts.choice
      ? `It ends your ${id} and picks none of your choices. If you still need the pick, ask again: ${call('mail', 'reply', { mailId: m.id, kind: 'ask', text: FILL, choices: ['…'] })}.`
      : `It ends your ${id} and needs no reply. If it is not what you asked for, say so: ${call('mail', 'reply', { mailId: m.id, kind: 'ask', text: FILL })}.`
  const owed = ask ? ops.owed(m.sender, ask.rootId) : null
  return owed ? `${ends} You still owe ${partyText(m.sender, ops)} the answer to ${owed.id} ${quotedFirstLine(owed)}.` : ends
}

function age(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (s < 90) return `${s}s`
  if (s < 90 * 60) return `${Math.round(s / 60)}m`
  if (s < 36 * 3600) return `${Math.round(s / 3600)}h`
  return `${Math.round(s / 86400)}d`
}
