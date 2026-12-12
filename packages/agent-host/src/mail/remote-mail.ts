import type { MailAcross } from './across.js'
import type { Mailbox } from './mailbox.js'
import { checkedBody, checkedChoices } from './rules.js'
import { MailRefused } from './port.js'
import type { MailImpl } from './port.js'

/**
 * The mailbox of a linked computer (design §10, the remote implementation hands mail to the receiving side): the host there writes the mail or refuses it, and
 * only then is the caller's copy written here (mail/across.ts). A refusal writes nothing anywhere
 */
export function remoteMail(across: Pick<MailAcross, 'send'>, mailbox: Pick<Mailbox, 'replyOf'>, address: (sessionId: string) => string): MailImpl {
  const send = async (caller: string, input: { to: string; text: string; needsReply: boolean; replyTo?: string; ends?: boolean; choices?: readonly string[]; choice?: number }) => {
    const { choices: given, ...rest } = input
    const choices = checkedChoices(given)
    const r = await across.send(caller, { ...rest, text: checkedBody(input.text), ...(choices ? { choices } : {}) })
    if (!r.ok) throw new MailRefused({ why: 'across', to: input.to, said: r.said })
    return { id: r.messageId, to: r.address || input.to, ended: r.ended, withdrawn: r.withdrawn }
  }
  return {
    send: async (caller, { via: _via, ...input }) => {
      const { id, to } = await send(caller, input)
      return { id, to }
    },
    // The kind is worked out here, where the caller's rows are (`Mailbox.replyOf`); the other side ends the ask only if it still waits there
    reply: async (caller, input) => {
      const r = mailbox.replyOf(address(caller), input)
      const sent = await send(caller, { to: r.other, text: r.text, ...r.wire })
      return { ...sent, answers: r.target, text: r.text }
    },
  }
}
