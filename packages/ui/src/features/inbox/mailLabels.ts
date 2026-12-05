import type { MailItem, MailTaskRow } from '@cc/protocol/client'

/**
 * How the Inbox words the mailbox (design §8). The host names the parties and keeps each mail's marks; these only turn them into the
 * screen's words, so a state word this build does not know is shown as the host wrote it.
 */

/** The host's state words for a task as the screen says them; a word this build does not know is shown as the host wrote it */
const STATE_WORDS = new Map([
  ['open', 'Open'],
  ['running', 'Running'],
  ['held', 'Held'],
  ['released', 'Released'],
])
/** How work ends as work ends: finished, answered, reported, marked done. Any other end is said beside Done */
const PLAIN_ENDS = ['finished', 'answered', 'reported', 'done']

/** A task's state as a word (#1577); a question to the person not answered yet waits on them */
export function taskStateLabel(t: Pick<MailTaskRow, 'state' | 'outcome' | 'assignee'>): string {
  if (t.state === 'done') return t.outcome && !PLAIN_ENDS.includes(t.outcome) ? `Done (${t.outcome})` : 'Done'
  if (t.state === 'open' && t.assignee.kind === 'person') return 'Waiting on you'
  return STATE_WORDS.get(t.state) ?? t.state
}

/** A mail's marks as a word (design §8): waiting on the person's reply, on another's, answered, or nothing to say */
export function mailStateLabel(m: Pick<MailItem, 'needsReply' | 'answered' | 'to'>): string {
  if (m.needsReply) return m.to.kind === 'person' ? 'Waiting on you' : 'Needs a reply'
  return m.answered ? 'Answered' : ''
}

/** What the list of a mail's choices says it is: to pick from, then what became of it */
export function choicesLabel(answered: boolean, picked: boolean, open: boolean): string {
  if (picked) return 'You chose'
  if (answered) return 'Answered'
  return open ? 'Choose one' : 'Not answered'
}
