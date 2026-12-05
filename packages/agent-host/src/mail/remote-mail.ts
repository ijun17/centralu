import type { MailboxRecords } from '../dev-services/store/mailbox.js'
import type { MailAcross } from './across.js'
import { checkedBody } from './mailbox.js'
import { MailRefused } from './port.js'
import type { MailImpl } from './port.js'

/**
 * The mailbox of a linked computer (design §10 "원격 구현 다른 기기의 받는 쪽으로 넘김"): the host there writes the mail or refuses it, and
 * only then is the caller's copy written here (mail/across.ts). A refusal writes nothing anywhere
 */
export function remoteMail(across: Pick<MailAcross, 'send'>, records: Pick<MailboxRecords, 'message' | 'recipients'>, address: (sessionId: string) => string): MailImpl {
  const send = async (caller: string, input: { to: string; text: string; needsReply: boolean; replyTo?: string; choices?: readonly string[]; choice?: number }) => {
    const r = await across.send(caller, { to: input.to, text: checkedBody(input.text), needsReply: input.needsReply, ...(input.replyTo ? { replyTo: input.replyTo } : {}), ...(input.choices ? { choices: [...input.choices] } : {}), ...(input.choice !== undefined ? { choice: input.choice } : {}) })
    if (!r.ok) throw new MailRefused({ why: 'across', to: input.to, said: r.said })
    return { id: r.messageId, to: r.address || input.to }
  }
  return {
    send: (caller, { via: _via, ...input }) => send(caller, input),
    reply: async (caller, input) => {
      const answers = records.message(input.mailId.trim())
      if (!answers) throw new MailRefused({ why: 'unknown_message', mailId: input.mailId })
      // A reply to one's own mail goes to its recipient (design §5.1)
      const to = answers.sender === address(caller) ? records.recipients(answers.id)[0]?.recipient : answers.sender
      if (!to) throw new MailRefused({ why: 'unknown_message', mailId: answers.id })
      return { ...(await send(caller, { to, text: input.text, needsReply: false, replyTo: answers.id, ...(input.choice !== undefined ? { choice: input.choice } : {}) })), answers }
    },
  }
}
