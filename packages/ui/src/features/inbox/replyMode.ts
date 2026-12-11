import type { MailItem } from '@cc/protocol/client'
import type { MailReply } from '../session/ReplyBox.jsx'

/**
 * A mail's reply box (`ReplyBox`): the person's words go to the mail as their reply, never to the session as a turn. On mail with
 * choices, words pick none of them (design §5.2).
 */
export function replyMode(mail: Pick<MailItem, 'id' | 'choices'>, answer: (id: string, text: string, choice?: number) => Promise<boolean>): MailReply {
  return { mailId: mail.id, send: (text) => answer(mail.id, text, mail.choices ? 0 : undefined) }
}
