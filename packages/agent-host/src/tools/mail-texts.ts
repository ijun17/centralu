import { oneLineText } from '@cc/protocol'
import type { MailRow } from '../dev-services/store/mailbox.js'
import { CENTRALU, isPerson, senderKind } from '../mail/address.js'
import type { MailTexts, StopReason } from '../mail/mail-texts.js'
import type { ReaderMail, MailView, Refusal } from '../mail/port.js'
import type { ToolOutput } from '../apps/contract.js'
import { quote, toolRefusal } from './answer.js'
import { call, FILL } from '../call-shape.js'
import { sessionLabel, shortId, unresolvedText } from '../session-ref.js'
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
  return p ? sessionLabel(p) : address
}

export function appName(address: string, ops: MailView): string {
  return JSON.stringify(oneLineText(ops.party(address)?.name ?? address, 80))
}

const quotedFirstLine = (m: MailRow): string => JSON.stringify(oneLineText(m.body.split('\n').find((l) => l.trim()) ?? '', FIRST_LINE_CHARS))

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
  const lines = [headOf(i, ops), quote(m.body)]
  if (m.choices) lines.push(choicesText(m.choices))
  if (m.facts.choice) lines.push(`It picks ${m.facts.choice.n === 0 ? 'none of the choices' : `choice ${m.facts.choice.n}: ${JSON.stringify(m.facts.choice.text)}`}.`)
  if (i.row) lines.push(answerLine(m, ops))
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
  const needs = m.needsReply ? 'It needs your reply.' : m.choices ? 'It needs no reply; if you answer, pick a choice.' : 'It needs no reply.'
  // An app's mail that needs a reply is only ever the work of a session it started (design §7); its other mail, `notify`'s (§12), needs none
  const startedYou = senderKind(m.sender) === 'app' && m.needsReply ? ', which started you' : ''
  return `[Centralu] Mail from ${from}${startedYou || agent}. ${needs} Id: ${m.id}`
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
function deliveredLine(i: ReaderMail, view: MailView): string {
  const m = i.message
  if (m.sender === CENTRALU) return `- Centralu, ${m.id}: ${quotedFirstLine(m)}`
  const from = isPerson(m.sender) ? 'the person' : partyText(m.sender, view)
  const what = m.replyTo !== null && !m.needsReply ? `, a reply to your ${m.replyTo}` : m.needsReply ? `, needs your reply${m.choices ? ', with choices' : ''}` : m.choices ? ', with choices, needs no reply' : ''
  return `- ${from}, ${m.id}${what}: ${quotedFirstLine(m)}`
}

/** The words Centralu gives an agent about mail (W7 to W11, W16 to W19) */
export const MAIL_TEXTS: MailTexts = {
  handledWithoutReply: (m, by) => notice(`${by ? sessionLabel(by) : 'The person'} marked your ${m.id} ${quotedFirstLine(m)} handled without replying. Needs no reply.`),
  delivered: (items, view) => {
    const [only] = items
    if (only && items.length === 1) return mailText(only, view)
    return [`[Centralu] ${items.length} messages. Read them with ${call('mail', 'read')} before you act on them:`, ...items.map((i) => deliveredLine(i, view))].join('\n')
  },
  reminder: (items, view) => {
    const lines = items.map((i) => `- ${i.message.id} from ${partyText(i.message.sender, view)}: ${quotedFirstLine(i.message)} → ${call('mail', 'reply', { mailId: i.message.id, text: FILL, ...(i.message.choices ? { choice: 1 } : {}) })}`)
    const one = items[0]?.message.id ?? ''
    return [notice('You rested without replying to:'), ...lines, `If one needs nothing from you: ${call('mail', 'handled', { mailId: one })}.`].join('\n')
  },
  unansweredAfterReminders: (m, by) => notice(`${sessionLabel(by)} did not answer your ${m.id} ${quotedFirstLine(m)} after two reminders, so Centralu marked it handled. Needs no reply.`),
  stoppedWithout: (m, by, reason) => notice(`${sessionLabel(by)} stopped (${STOPPED[reason.why](reason)}) without answering your ${m.id} ${quotedFirstLine(m)}, so Centralu marked it handled. Needs no reply.`),
  senderArchived: (m, by) => notice(`${sessionLabel(by)} was archived, so Centralu withdrew its ${m.id} ${quotedFirstLine(m)}. Needs no reply.`),
  notArrived: (tasks) => {
    const [only] = tasks
    return notice(
      only && tasks.length === 1
        ? `Your task ${only.id} to ${only.name} did not arrive: the link failed while it was being sent, and nobody is working on it. Give it again if it is still needed. Needs no reply.`
        : `${tasks.length} of your tasks did not arrive: ${tasks.map((t) => `${t.id} to ${t.name}`).join(', ')}. The link failed while they were being sent, and nobody is working on them. Give them again if they are still needed. Needs no reply.`,
    )
  },
  unknownMessage: (id) => `there is no message ${id} you can read; check the id with ${call('mail', 'read')}.`,
  refused: (r, view) => mailRefusal(r, 'sent', view).text,
}

/** A refusal in the tool's words (W21 to W23b) */
export function mailRefusal(r: Refusal, what: string, ops: MailView): ToolOutput {
  switch (r.why) {
    case 'unknown_message':
      return toolRefusal(what, `there is no mail ${r.mailId} you can read.`, `find it with ${call('mail', 'find')}.`)
    case 'not_yours':
      return toolRefusal(what, `you neither sent nor were sent ${r.mailId}; only its sender and the one it went to answer or handle it.`)
    case 'notice':
      return toolRefusal(what, `${r.mailId} is a notice from Centralu, which takes no reply. If someone needs to hear about it, mail them.`)
    case 'choice_needed':
      return toolRefusal(what, `${r.mailId} offers choices, so give choice as one of their numbers:\n${choicesText(r.choices).split('\n').slice(1).join('\n')}`)
    case 'no_choices':
      return toolRefusal(what, `${r.mailId} offers no choices; answer in text.`)
    case 'choice_zero_text':
      return toolRefusal(what, 'choice 0 means none of these, so say what in text.')
    case 'too_long':
      return toolRefusal(what, `mail holds at most ${r.limit.toLocaleString('en-US')} characters.`, 'shorten it, or write the rest to a file and give its path.')
    case 'untrusted':
      return toolRefusal(what, `${partyText(r.to, ops)} is in ${r.projectName}, which the person does not trust now. It can still be read: ${call('sessions', 'read', { sessionId: ops.party(r.to)?.id ?? r.to })}.`)
    case 'no_parent':
      return r.app
        ? toolRefusal(what, `the app ${JSON.stringify(r.app)} started you and takes no new mail; reply to its task with your answer.`, 'send to "person".', true)
        : toolRefusal(what, 'the person started you, so you have no parent.', 'send to "person".', true)
    case 'assistant_mail':
      return toolRefusal(what, "the Assistant's mail is read only by the Assistant.")
    case 'across': {
      // W24: a session archived there is refused as one archived here
      const gone = r.said.fact === 'refused' && r.said.why === 'gone' ? ops.party(r.to) : undefined
      return gone ? archivedRefusal(what, gone) : toolRefusal(what, acrossRefused(r.said, partyText(r.to, ops)))
    }
    case 'unknown_session':
      return toolRefusal(what, unresolvedText({ ok: false, why: 'unknown', word: r.word, candidates: [] }))
    case 'cannot_write': {
      const gone = r.reason === 'gone' && r.to !== 'assistant' ? ops.party(r.to) : undefined
      return gone ? archivedRefusal(what, gone) : toolRefusal(what, cannotWrite(r.to, r.reason, ops))
    }
  }
}

/** W24's one refusal for mail to an archived session, with how to read it */
export function archivedRefusal(what: string, s: { id: string; name: string }): ToolOutput {
  return toolRefusal(what, `${sessionLabel(s)} is archived, and an archived session gets no mail. It can still be read with ${call('sessions', 'read', { sessionId: shortId(s.id) })}.`, 'start a new session, or ask the person to restore it.')
}

function cannotWrite(to: string, reason: Extract<Refusal, { why: 'cannot_write' }>['reason'], ops: MailView): string {
  if (to === 'assistant') return 'there is no Assistant to ask yet: write to the person instead.'
  const who = partyText(to, ops)
  if (reason === 'elsewhere') return `${who} is on another computer that mail from here does not reach.`
  if (reason === 'bad_address') return `${JSON.stringify(oneLineText(to, 80))} names no session; give a session id as find shows it.`
  return `you may not mail ${who}.`
}
