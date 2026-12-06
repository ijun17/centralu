import type { MailItem } from '@cc/protocol/client'

/**
 * How the Inbox words the mailbox (design §8). The host names the parties and keeps each mail's marks; these only turn them into the
 * screen's words, so a state word this build does not know is shown as the host wrote it.
 */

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
