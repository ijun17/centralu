import type { MailItem } from '@cc/protocol/client'
import type { MailReply } from '../session/ReplyBox.jsx'

export function replyMode(mail: Pick<MailItem, 'id' | 'choices'>, answer: (id: string, text: string, choice?: number) => Promise<boolean>): MailReply {
  return { mailId: mail.id, send: (text) => answer(mail.id, text, mail.choices ? 0 : undefined) }
}
