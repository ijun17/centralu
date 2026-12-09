import type { MailItem } from '@cc/protocol/client'
import type { ComposerMode } from '../session/SessionView.js'

/**
 * A mail's reply box in a session pane (`ComposerMode` "reply"): the person's words go to the mail as their reply, never to the
 * session as a turn. On mail with choices, words pick none of them (design §5.2).
 */
export function replyMode(mail: Pick<MailItem, 'id' | 'choices'>, answer: (id: string, text: string, choice?: number) => Promise<boolean>): Extract<ComposerMode, { kind: 'reply' }> {
  return { kind: 'reply', mailId: mail.id, send: (text) => answer(mail.id, text, mail.choices ? 0 : undefined) }
}
