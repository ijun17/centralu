import type { Mailbox } from './mailbox.js'
import type { MailQuery, MailReads } from './mail-reads.js'
import type { MailImpl, MailPort, ReplyInput } from './port.js'

export type LocalMail = MailImpl & Pick<MailPort, 'view' | 'handled' | 'read' | 'unread'> & {
  replyGoesTo(caller: string, input: ReplyInput): string
  find(caller: string, q: MailQuery): Promise<ReturnType<MailReads['find']>>
}

export function localMail(mailbox: Mailbox, address: (sessionId: string) => string): LocalMail {
  const me = address
  return {
    view: (caller) => mailbox.reads.view(me(caller)),
    send: async (caller, { via, ...input }) => {
      const m = mailbox.send(me(caller), { ...input, ...(via ? { via } : {}) })
      return { id: m.id, to: input.to }
    },
    replyGoesTo: (caller, input) => mailbox.replyGoesTo(me(caller), input),
    reply: async (caller, input) => {
      const r = mailbox.reply(me(caller), input)
      return { id: r.message.id, to: r.to, answers: r.answers, text: r.message.body, ended: r.ended, withdrawn: r.withdrawn }
    },
    handled: async (caller, mailId) => mailbox.handled(me(caller), mailId),
    read: async (caller, mailId) => mailbox.reads.read(me(caller), mailId),
    unread: async (caller, fits) => mailbox.reads.unread(me(caller), fits),
    find: async (caller, q) => mailbox.reads.find(me(caller), q),
  }
}
