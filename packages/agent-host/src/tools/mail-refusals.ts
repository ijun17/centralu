import { oneLineText } from '@cc/protocol'
import type { ToolOutput } from '../apps/contract.js'
import type { MailView, Refusal } from '../mail/mailbox.js'
import { refuse } from './answer.js'
import { call } from '../call-shape.js'
import { label, shortId, unresolvedText } from '../session-ref.js'
import { acrossRefused } from './remote-texts.js'
import { choicesText, partyText } from './mail-texts.js'

/** A refusal in the tool's words (W21 to W23b) */
export function mailRefusal(r: Refusal, what: string, ops: MailView): ToolOutput {
  switch (r.why) {
    case 'unknown_message':
      return refuse(what, `there is no mail ${r.mailId} you can read.`, `find it with ${call('mail', 'find')}.`)
    case 'not_yours':
      return refuse(what, `you neither sent nor were sent ${r.mailId}; only its sender and the one it went to answer or handle it.`)
    case 'notice':
      return refuse(what, `${r.mailId} is a notice from Centralu, which takes no reply. If someone needs to hear about it, mail them.`)
    case 'choice_needed':
      return refuse(what, `${r.mailId} offers choices, so give choice as one of their numbers:\n${choicesText(r.choices).split('\n').slice(1).join('\n')}`)
    case 'no_choices':
      return refuse(what, `${r.mailId} offers no choices; answer in text.`)
    case 'choice_zero_text':
      return refuse(what, 'choice 0 means none of these, so say what in text.')
    case 'too_long':
      return refuse(what, `mail holds at most ${r.limit.toLocaleString('en-US')} characters.`, 'shorten it, or write the rest to a file and give its path.')
    case 'untrusted':
      return refuse(what, `${partyText(r.to, ops)} is in ${r.projectName}, which the person does not trust now. It can still be read: ${call('sessions', 'read', { sessionId: ops.party(r.to)?.id ?? r.to })}.`)
    case 'no_parent':
      return r.app
        ? refuse(what, `the app ${JSON.stringify(r.app)} started you and takes no new mail; reply to its task with your answer.`, 'send to "person".', true)
        : refuse(what, 'the person started you, so you have no parent.', 'send to "person".', true)
    case 'assistant_mail':
      return refuse(what, "the Assistant's mail is read only by the Assistant.")
    case 'across': {
      // W24: a session archived there is refused as one archived here
      const gone = r.said.fact === 'refused' && r.said.why === 'gone' ? ops.party(r.to) : undefined
      return gone ? archivedRefusal(what, gone) : refuse(what, acrossRefused(r.said, partyText(r.to, ops)))
    }
    case 'unknown_session':
      return refuse(what, unresolvedText({ ok: false, why: 'unknown', word: r.word, candidates: [] }))
    case 'cannot_write': {
      const gone = r.reason === 'gone' && r.to !== 'assistant' ? ops.party(r.to) : undefined
      return gone ? archivedRefusal(what, gone) : refuse(what, cannotWrite(r.to, r.reason, ops))
    }
  }
}

/** W24's one refusal for mail to an archived session, with how to read it */
export function archivedRefusal(what: string, s: { id: string; name: string }): ToolOutput {
  return refuse(what, `${label(s)} is archived, and an archived session gets no mail. It can still be read with ${call('sessions', 'read', { sessionId: shortId(s.id) })}.`, 'start a new session, or ask the person to restore it.')
}

function cannotWrite(to: string, reason: Extract<Refusal, { why: 'cannot_write' }>['reason'], ops: MailView): string {
  if (to === 'assistant') return 'there is no Assistant to ask yet: write to the person instead.'
  const who = partyText(to, ops)
  if (reason === 'elsewhere') return `${who} is on another computer that mail from here does not reach.`
  if (reason === 'bad_address') return `${JSON.stringify(oneLineText(to, 80))} names no session; give a session id as find shows it.`
  return `you may not mail ${who}.`
}
