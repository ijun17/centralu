import type { MailItem } from '@cc/protocol/client'

export function mailStateLabel(m: Pick<MailItem, 'needsReply' | 'answered' | 'to'>): string {
  if (m.needsReply) return m.to.kind === 'person' ? 'Waiting on you' : 'Needs a reply'
  return m.answered ? 'Answered' : ''
}

export function choicesLabel(answered: boolean, picked: boolean, open: boolean): string {
  if (picked) return 'You chose'
  if (answered) return 'Answered'
  return open ? 'Waiting for your answer' : 'Not answered'
}
