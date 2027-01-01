import type { MailAcross } from './across.js'
import type { Mailbox } from './mailbox.js'
import { checkedBody, checkedChoices } from './rules.js'
import { MailRefused } from './port.js'
import type { LaterMark, MailImpl } from './port.js'

export function remoteMail(across: Pick<MailAcross, 'send'>, mailbox: Pick<Mailbox, 'replyOf'>, address: (sessionId: string) => string): MailImpl {
  const send = async (caller: string, input: { to: string; text: string; needsReply: boolean; replyTo?: string; ends?: boolean; choices?: readonly string[]; choice?: number; later?: LaterMark }) => {
    const { choices: given, ...rest } = input
    const choices = checkedChoices(given)
    const r = await across.send(caller, { ...rest, text: checkedBody(input.text), ...(choices ? { choices } : {}) })
    if (!r.ok) throw new MailRefused({ why: 'across', to: input.to, said: r.said })
    return { id: r.messageId, to: r.address || input.to, ended: r.ended, withdrawn: r.withdrawn }
  }
  return {
    send: async (caller, { via: _via, also, ...input }) => {
      also?.(null)
      const { id, to } = await send(caller, input)
      return { id, to }
    },
    reply: async (caller, input) => {
      const r = mailbox.replyOf(address(caller), input)
      const sent = await send(caller, { to: r.other, text: r.text, ...r.wire, ...(r.facts.later ? { later: r.facts.later } : {}) })
      return { ...sent, answers: r.target, text: r.text }
    },
  }
}
