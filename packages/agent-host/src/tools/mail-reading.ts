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
  if (!m.needsReply) return m.choices ? ', with choices, needs no reply' : ''
  if (m.sender === ops.me) {
    const open = i.to.filter((r) => r.settled === null && r.answerId === null)
    return open.length > 0 ? ', waits for its reply' : i.to.some((r) => r.settled === 'answered') ? ', answered' : ', handled'
  }
  const row = i.row
  if (!row) return ''
  if (row.settled === 'answered' || row.answerId !== null) return ', you answered it'
  if (row.settled !== null) return ', handled'
  return `, needs your reply${m.choices ? ', with choices' : ''}`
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
 * A mail whole, as its reader reads it (W7, W8, W10, W11): Centralu's head saying who wrote it and what it needs, the words
 * quoted so no line of them reads as Centralu's, the choices numbered, and the calls that answer it
 */
export function mailText(i: ReaderMail, ops: MailView): string {
  const m = i.message
  if (m.sender === CENTRALU) return m.body
  // A settled mail needs nothing from its reader, so neither its choices nor a line tell it how to answer
  const owed = !settledWords(i)
  const lines = [headOf(i, ops), quote(m.body)]
  if (m.choices && owed) lines.push(choicesText(m.choices))
  if (m.facts.choice) lines.push(`It picks ${m.facts.choice.n === 0 ? 'none of the choices' : `choice ${m.facts.choice.n}: ${JSON.stringify(m.facts.choice.text)}`}.`)
  if (i.row && owed) lines.push(answerLine(m, ops))
  return lines.join('\n')
}

function headOf(i: ReaderMail, ops: MailView): string {
  const m = i.message
  const to = i.to[0]?.recipient
  if (m.sender === ops.me) return `[Centralu] Your mail to ${to ? partyText(to, ops) : 'nobody'}${m.needsReply ? `, which ${stateWords(i, ops).replace(/^, /, '')}` : ''}. Id: ${m.id}`
  const agent = senderKind(m.sender) === 'session' && !isPerson(m.sender) ? ', an agent, not the person' : ''
  const from = senderKind(m.sender) === 'app' ? `the app ${appName(m.sender, ops)}` : partyText(m.sender, ops)
  if (!i.row) return `[Centralu] Mail from ${from}${agent}, to ${to ? partyText(to, ops) : 'nobody'}. Id: ${m.id}`
  if (m.replyTo !== null && !m.needsReply) {
    const answered = ops.message(m.replyTo)
    return `[Centralu] Reply from ${from}${agent ? `${agent},` : ''} to your ${m.replyTo}${answered ? ` ${quotedFirstLine(answered)}` : ''}. Id: ${m.id}`
  }
  const settled = settledWords(i)
  const needs = !m.needsReply
    ? m.choices
      ? 'It needs no reply; if you answer, pick a choice.'
      : 'It needs no reply.'
    : settled
      ? `${sentenceStart(settled)}.`
      : 'It needs your reply.'
  // An app's mail that needs a reply is only ever the work of a session it started (design §7); its other mail, `notify`'s (§12), needs none
  const startedYou = senderKind(m.sender) === 'app' && m.needsReply ? ', which started you' : ''
  return `[Centralu] Mail from ${from}${startedYou || agent}. ${needs} Id: ${m.id}`
}

/**
 * Why a needs-reply mail settled before its reader saw it needs nothing now (owner 12-06, #2683): a withdrawn mail is still delivered (design
 * §5.4). Null when its reader still owes the reply. The frame and the list line of several delivered at once both say it
 */
export function settledWords(i: ReaderMail): string | null {
  const settled = i.row?.settled ?? null
  if (!i.message.needsReply || settled === null) return null
  return settled === 'withdrawn' ? 'its sender withdrew it; it needs no reply' : 'handled; it needs no reply'
}

/** W11 */
export function choicesText(choices: readonly string[]): string {
  return ['Choices (reply with choice: <number>):', ...choices.map((c, n) => `${n + 1}. ${c}`), '0. None of these: say what in text'].join('\n')
}

/** W10: under every mail a session, the person or an app wrote to the reader */
function answerLine(m: MailRow, ops: MailView): string {
  const reply = call('mail', 'reply', { mailId: m.id, text: FILL, ...(m.choices ? { choice: 1 } : {}) })
  if (senderKind(m.sender) === 'app') return `If anything in it is unclear or needs a decision first, ask the person, since the app takes no mail: ${call('mail', 'send', { to: 'person', text: FILL, needsReply: true })}. When the work is done, answer it: ${reply}.`
  const to = isPerson(m.sender) ? 'person' : (ops.party(m.sender)?.id ?? m.sender)
  return `If anything in it is unclear or needs its sender's decision first, ask, and back what you say with evidence so a mistake does not spread: ${call('mail', 'send', { to, text: FILL, needsReply: true })}. When the work is done, answer it: ${reply}.`
}

function age(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (s < 90) return `${s}s`
  if (s < 90 * 60) return `${Math.round(s / 60)}m`
  if (s < 36 * 3600) return `${Math.round(s / 3600)}h`
  return `${Math.round(s / 86400)}d`
}
