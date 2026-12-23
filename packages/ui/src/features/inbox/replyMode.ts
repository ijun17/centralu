import type { MailItem } from '@cc/protocol/client'
import type { MailReply } from '../session/ReplyBox.jsx'

export function replyMode(mail: Pick<MailItem, 'id' | 'choices' | 'sender'>, answer: (id: string, text: string, choice?: number) => Promise<boolean>): MailReply {
  return { mailId: mail.id, sessionId: mail.sender.sessionId, send: (text) => answer(mail.id, text, mail.choices ? 0 : undefined) }
}
