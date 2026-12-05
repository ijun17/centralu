import { oneLineText } from '@cc/protocol'
import type { MailRow } from '../dev-services/store/mailbox.js'
import { CENTRALU, isPerson, senderKind } from '../mail/address.js'
import type { MailTexts, StopReason } from '../mail/mail-texts.js'
import type { MailItem, MailView } from '../mail/port.js'
import { quote } from './answer.js'
import { call, FILL } from '../call-shape.js'
import { label } from '../session-ref.js'
import { notice } from '../notice.js'
import { acrossRefused } from './remote-texts.js'

/*
 * How a mail reads (W7 to W11, W19): who wrote it to whom, where it stands, the mail whole with its choices and the calls
 * that answer it, and the notices the mailbox writes (`MAIL_TEXTS`). The mail tool's answers and refusals use them.
 */

/** A mail's first line as a list or a notice shows it */
const FIRST_LINE_CHARS = 100

/** A party as a sentence names it to the reader: a session by its label, the person, the app "x", Centralu */
export function partyText(address: string, ops: MailView): string {
  if (isPerson(address)) return 'the person'
  if (address === CENTRALU) return 'Centralu'
  if (senderKind(address) === 'app') return `the app ${appName(address, ops)}`
  const p = ops.party(address)
  return p ? label(p) : address
}

export function appName(address: string, ops: MailView): string {
  return JSON.stringify(oneLineText(ops.party(address)?.name ?? address, 80))
}

const firstLine = (m: MailRow): string => JSON.stringify(oneLineText(m.body.split('\n').find((l) => l.trim()) ?? '', FIRST_LINE_CHARS))

/** Where a mail stands for the reader, as a list line ends: what it owes or waits for */
function stateWords(i: MailItem, ops: MailView): string {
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
export function listLine(i: MailItem, ops: MailView): string {
  const m = i.message
  const to = i.to[0]?.recipient
  const who = m.sender === ops.me ? `to ${to ? partyText(to, ops) : 'nobody'}` : i.row ? `from ${partyText(m.sender, ops)}` : `from ${partyText(m.sender, ops)} to ${to ? partyText(to, ops) : 'nobody'}`
  const unread = i.row && i.row.readAt === null ? ', unread' : ''
  return `${m.id} ${who}, ${age(m.createdAt)} ago${unread}${stateWords(i, ops)}: ${firstLine(m)}`
}

/**
 * A mail whole, as its reader reads it (W7, W8, W10, W11): Centralu's head saying who wrote it and what it needs, the words
 * quoted so no line of them reads as Centralu's, the choices numbered, and the calls that answer it
 */
export function mailText(i: MailItem, ops: MailView): string {
  const m = i.message
  if (m.sender === CENTRALU) return m.body
  const lines = [headOf(i, ops), quote(m.body)]
  if (m.choices) lines.push(choicesText(m.choices))
  if (m.facts.choice) lines.push(`It picks ${m.facts.choice.n === 0 ? 'none of the choices' : `choice ${m.facts.choice.n}: ${JSON.stringify(m.facts.choice.text)}`}.`)
  if (i.row) lines.push(answerLine(m, ops))
  return lines.join('\n')
}

function headOf(i: MailItem, ops: MailView): string {
  const m = i.message
  const to = i.to[0]?.recipient
  if (m.sender === ops.me) return `[Centralu] Your mail to ${to ? partyText(to, ops) : 'nobody'}${m.needsReply ? `, which ${stateWords(i, ops).replace(/^, /, '')}` : ''}. Id: ${m.id}`
  const agent = senderKind(m.sender) === 'session' && !isPerson(m.sender) ? ', an agent, not the person' : ''
  const from = senderKind(m.sender) === 'app' ? `the app ${appName(m.sender, ops)}` : partyText(m.sender, ops)
  if (!i.row) return `[Centralu] Mail from ${from}${agent}, to ${to ? partyText(to, ops) : 'nobody'}. Id: ${m.id}`
  if (m.replyTo !== null && !m.needsReply) {
    const answered = ops.message(m.replyTo)
    return `[Centralu] Reply from ${from}${agent ? `${agent},` : ''} to your ${m.replyTo}${answered ? ` ${firstLine(answered)}` : ''}. Id: ${m.id}`
  }
  const needs = m.needsReply ? 'It needs your reply.' : m.choices ? 'It needs no reply; if you answer, pick a choice.' : 'It needs no reply.'
  return `[Centralu] Mail from ${from}${senderKind(m.sender) === 'app' ? ', which started you' : agent}. ${needs} Id: ${m.id}`
}

/** W11 */
export function choicesText(choices: readonly string[]): string {
  return ['Choices (reply with choice: <number>):', ...choices.map((c, n) => `${n + 1}. ${c}`), '0. None of these: say what in text'].join('\n')
}

/** W10: under every mail a session, the person or an app wrote to the reader */
function answerLine(m: MailRow, ops: MailView): string {
  const reply = call('mail', 'reply', { mailId: m.id, text: FILL, ...(m.choices ? { choice: 1 } : {}) })
  if (senderKind(m.sender) === 'app') return `If anything in it is unclear, ask the person, since the app takes no mail: ${call('mail', 'send', { to: 'person', text: FILL, needsReply: true })}. To answer it: ${reply}.`
  const to = isPerson(m.sender) ? 'person' : (ops.party(m.sender)?.id ?? m.sender)
  return `If anything in it is unclear, ask its sender, and back what you say with evidence so a mistake does not spread: ${call('mail', 'send', { to, text: FILL, needsReply: true })}. To answer it: ${reply}.`
}

function age(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (s < 90) return `${s}s`
  if (s < 90 * 60) return `${Math.round(s / 60)}m`
  if (s < 36 * 3600) return `${Math.round(s / 3600)}h`
  return `${Math.round(s / 86400)}d`
}

/** W19's words for why a session stopped */
const STOPPED: Record<StopReason['why'], (r: StopReason) => string> = {
  person: () => 'the person stopped it',
  error: (r) => `it failed: ${oneLineText('error' in r ? r.error : '', 160)}`,
  limit: () => 'its usage limit',
  archived: () => 'it was archived',
  deleted: () => 'it was deleted',
  stoppedBy: (r) => ('you' in r && r.you ? 'you stopped it' : 'its parent stopped it'),
}

/** W9: one line of a delivery of several */
function deliveredLine(i: MailItem, view: MailView): string {
  const m = i.message
  if (m.sender === CENTRALU) return `- Centralu, ${m.id}: ${firstLine(m)}`
  const from = isPerson(m.sender) ? 'the person' : partyText(m.sender, view)
  const what = m.replyTo !== null && !m.needsReply ? `, a reply to your ${m.replyTo}` : m.needsReply ? `, needs your reply${m.choices ? ', with choices' : ''}` : m.choices ? ', with choices, needs no reply' : ''
  return `- ${from}, ${m.id}${what}: ${firstLine(m)}`
}

/** The words Centralu gives an agent about mail (W7 to W11, W16 to W19) */
export const MAIL_TEXTS: MailTexts = {
  chainClosed: (root, outcome, ids) => {
    const what = outcome === 'dropped' ? 'dropped' : outcome === 'finished' ? 'marked done' : 'closed'
    const withdrew = ids.length === 0 ? '' : ` and withdrew what they asked of you in it (${ids.join(', ')})`
    return notice(`The person ${what} the mail that began with ${root}${withdrew}. Do not continue that work. Centralu did not stop your turn: if you are still working on it, stop it yourself. What you send in it still reaches the person.`)
  },
  handledWithoutReply: (m, by) => notice(`${by ? label(by) : 'The person'} marked your ${m.id} ${firstLine(m)} handled without replying. Needs no reply.`),
  delivered: (items, view) => {
    const [only] = items
    if (only && items.length === 1) return mailText(only, view)
    return [`[Centralu] ${items.length} messages. Read them with ${call('mail', 'read')} before you act on them:`, ...items.map((i) => deliveredLine(i, view))].join('\n')
  },
  reminder: (items, view) => {
    const lines = items.map((i) => `- ${i.message.id} from ${partyText(i.message.sender, view)}: ${firstLine(i.message)} → ${call('mail', 'reply', { mailId: i.message.id, text: FILL, ...(i.message.choices ? { choice: 1 } : {}) })}`)
    const one = items[0]?.message.id ?? ''
    return [notice('You rested without replying to:'), ...lines, `If one needs nothing from you: ${call('mail', 'handled', { mailId: one })}.`].join('\n')
  },
  unansweredAfterReminders: (m, by) => notice(`${label(by)} did not answer your ${m.id} ${firstLine(m)} after two reminders, so Centralu marked it handled. Needs no reply.`),
  stoppedWithout: (m, by, reason) => notice(`${label(by)} stopped (${STOPPED[reason.why](reason)}) without answering your ${m.id} ${firstLine(m)}, so Centralu marked it handled. Needs no reply.`),
  senderArchived: (m, by) => notice(`${label(by)} was archived, so Centralu withdrew its ${m.id} ${firstLine(m)}. Needs no reply.`),
  notArrived: (tasks) => {
    const [only] = tasks
    return notice(
      only && tasks.length === 1
        ? `Your task ${only.id} to ${only.name} did not arrive: the link failed while it was being sent, and nobody is working on it. Give it again if it is still needed. Needs no reply.`
        : `${tasks.length} of your tasks did not arrive: ${tasks.map((t) => `${t.id} to ${t.name}`).join(', ')}. The link failed while they were being sent, and nobody is working on them. Give them again if they are still needed. Needs no reply.`,
    )
  },
  unknownMessage: (id) => `there is no message ${id} you can read; check the id with ${call('mail', 'read')}.`,
  acrossRefused,
}
