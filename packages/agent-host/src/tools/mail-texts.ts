import { offersChoices, offersNoChoices, oneLineText } from '@cc/protocol'
import { CENTRALU, isPerson } from '../kernel/address.js'
import type { MailTexts, StopReason, ReaderMail, MailView, Refusal } from '../mail/port.js'
import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { toolRefusal } from './answer.js'
import { call, FILL } from '../kernel/call-shape.js'
import { choicesText, mailKind, mailText, partyText, quotedFirstLine, settledWords } from './mail-reading.js'
import { sessionLabel, shortId, unresolvedText } from '../kernel/session-ref.js'
import { notice } from '../kernel/notice.js'
import { acrossRefused } from './remote-texts.js'

/*
 * The notices the mailbox writes (`MAIL_TEXTS`, W9, W16 to W19) and the mail tool's refusals (W21 to W24); how one mail reads
 * is mail-reading.ts.
 */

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
  const settled = settledWords(i)
  const kind = mailKind(i)
  const what =
    kind === 'answer' ? `, an answer to your ${m.replyTo ?? ''}` : kind === 'note' ? ', a note' : `, an ask, ${settled ?? `needs your answer${m.choices ? ', with choices' : ''}`}`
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
  reminder: (items, view, toPerson) => {
    const lines = items.map((i) => `- ${i.message.id} from ${partyText(i.message.sender, view)}: ${quotedFirstLine(i.message)} → ${call('mail', 'reply', { mailId: i.message.id, kind: 'answer', text: FILL })}`)
    const one = items[0]?.message.id ?? ''
    // §1.5: an ask to the person they may have answered in the conversation, which only its sender closes
    const cards = toPerson.map((m) => ` You also have an open ask to the person, ${m.id} ${quotedFirstLine(m)}: if they answered it in the conversation, close it with ${call('mail', 'handled', { mailId: m.id })}.`)
    return [notice('You rested without answering:'), ...lines, `A question first: the same call with kind: "ask". If one needs nothing from you: ${call('mail', 'handled', { mailId: one })}.${cards.join('')}`].join('\n')
  },
  unansweredAfterReminders: (m, by) => notice(`${sessionLabel(by)} did not answer your ${m.id} ${quotedFirstLine(m)} after two reminders, so Centralu marked it handled. Needs no reply.`),
  stoppedWithout: (m, by, reason) =>
    reason.why === 'person' || reason.why === 'stoppedBy'
      ? notice(`${sessionLabel(by)} was stopped (${STOPPED[reason.why](reason)}) before answering your ${m.id} ${quotedFirstLine(m)}. It still owes you the reply, and gets your mail when it runs again. Needs no reply.`)
      : notice(`${sessionLabel(by)} stopped (${STOPPED[reason.why](reason)}) without answering your ${m.id} ${quotedFirstLine(m)}, so Centralu marked it handled. Needs no reply.`),
  senderArchived: (m, by) => notice(`${sessionLabel(by)} was archived, so Centralu withdrew its ${m.id} ${quotedFirstLine(m)}. Needs no reply.`),
  notArrived: (tasks) => {
    const [only] = tasks
    return notice(
      only && tasks.length === 1
        ? `Your ask ${only.id} to ${only.name} did not arrive: the link failed while it was being sent, so nobody has it. Send it again if it is still needed. Needs no reply.`
        : `${tasks.length} of your asks did not arrive: ${tasks.map((t) => `${t.id} to ${t.name}`).join(', ')}. The link failed while they were being sent, so nobody has them. Send them again if they are still needed. Needs no reply.`,
    )
  },
  unknownMessage: (id) => `there is no message ${id} you can read; check the id with ${call('mail', 'read')}.`,
  refused: (r, view) => mailRefusal(r, 'sent', view).text,
}

/** A text over the mailbox's limit (W21): also a start's task, which goes as mail */
export const mailTooLong = (what: string, limit: number): ToolOutput =>
  toolRefusal(what, `mail holds at most ${limit.toLocaleString('en-US')} characters.`, 'shorten it, or write the rest to a file and give its path.')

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
      return toolRefusal(what, `${offersChoices(r.mailId)}:\n${choicesText(r.choices).split('\n').slice(1).join('\n')}`)
    case 'no_choices':
      return toolRefusal(what, offersNoChoices(r.mailId))
    case 'choices_need_ask':
      return toolRefusal(what, 'choices are answers to pick from, so they go with kind: "ask".')
    case 'bad_choices':
      // The owner's sentence (#2813), whole: it says what an ask takes and that nothing went
      return { text: 'An ask offers 2 to 6 choices, each one line of at most 80 characters, none empty and no two the same; nothing was sent.', isError: true }
    case 'choice_needs_answer':
      return toolRefusal(what, 'choice picks from the ask you answer, so it goes with kind: "answer".')
    case 'no_text':
      return toolRefusal(what, 'give text (an answer may give choice instead).')
    case 'app_takes_answers':
      return toolRefusal(what, `the app takes no mail, so only an answer goes to it. To ask something first, ask the person: ${call('mail', 'send', { to: 'person', kind: 'ask', text: FILL })}.`)
    case 'too_long':
      return mailTooLong(what, r.limit)
    case 'signed_out':
      // The owner's sentence (#2813), whole
      return { text: `${r.tool} is signed out on this computer, so ${partyText(r.to, ops)} cannot read mail now; nothing was sent or kept. The person signs it in; to tell them: ${call('mail', 'send', { to: 'person', kind: 'note', text: FILL })}.`, isError: true }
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
  return toolRefusal(what, `${sessionLabel(s)} is archived, and an archived session gets no mail. It can still be read with ${call('sessions', 'read', { sessionId: shortId(s.id) })}.`, 'start a new session.')
}

function cannotWrite(to: string, reason: Extract<Refusal, { why: 'cannot_write' }>['reason'], ops: MailView): string {
  if (to === 'assistant') return 'there is no Assistant to ask yet: write to the person instead.'
  const who = partyText(to, ops)
  if (reason === 'elsewhere') return `${who} is on another computer that mail from here does not reach.`
  if (reason === 'bad_address') return `${JSON.stringify(oneLineText(to, 80))} names no session; give a session id as find shows it.`
  return `you may not mail ${who}.`
}
