import type { Mailbox } from './mailbox.js'
import type { MailImpl, MailPort } from './port.js'

/** The mailbox on this computer (design §10): the caller's address is the host's, never one the call names */
export type LocalMail = MailImpl & Pick<MailPort, 'view' | 'handled' | 'read' | 'unread'> & { find(caller: string, q: Parameters<Mailbox['find']>[1]): Promise<ReturnType<Mailbox['find']>> }

export function localMail(mailbox: Mailbox, address: (sessionId: string) => string): LocalMail {
  const me = address
  return {
    view: (caller) => mailbox.view(me(caller)),
    send: async (caller, { via, ...input }) => {
      const m = mailbox.send(me(caller), { ...input, ...(via ? { via } : {}) })
      return { id: m.id, to: input.to }
    },
    reply: async (caller, input) => {
      const r = mailbox.reply(me(caller), input)
      return { id: r.message.id, to: r.to, answers: r.answers }
    },
    handled: async (caller, mailId) => mailbox.handled(me(caller), mailId),
    read: async (caller, mailId) => mailbox.read(me(caller), mailId),
    unread: async (caller, fits) => mailbox.unread(me(caller), fits),
    find: async (caller, q) => mailbox.find(me(caller), q),
  }
}
