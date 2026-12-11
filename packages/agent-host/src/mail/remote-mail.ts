import type { MailAcross } from './across.js'
import type { Mailbox } from './mailbox.js'
import { checkedBody } from './rules.js'
import { MailRefused } from './port.js'
import type { MailImpl } from './port.js'

/**
 * The mailbox of a linked computer (design §10 "원격 구현 다른 기기의 받는 쪽으로 넘김"): the host there writes the mail or refuses it, and
 * only then is the caller's copy written here (mail/across.ts). A refusal writes nothing anywhere
 */
export function remoteMail(across: Pick<MailAcross, 'send'>, mailbox: Pick<Mailbox, 'replyOf'>, address: (sessionId: string) => string): MailImpl {
  const send = async (caller: string, input: { to: string; text: string; needsReply: boolean; replyTo?: string; ends?: boolean; choices?: readonly string[]; choice?: number }) => {
    const { choices, ...rest } = input
    const r = await across.send(caller, { ...rest, text: checkedBody(input.text), ...(choices ? { choices: [...choices] } : {}) })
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
      const asks = input.kind === 'ask'
      const sent = await send(caller, {
        to: r.other, text: r.text, needsReply: asks, replyTo: r.replyTo, ends: r.ends !== null,
        ...(r.choice ? { choice: r.choice.n } : {}), ...(asks && input.choices?.length ? { choices: input.choices } : {}),
      })
      return { ...sent, answers: r.target, text: r.text }
    },
  }
}
