import type { MailboxRecords } from '../dev-services/store/mailbox.js'
import { ROLE_VIA } from '../dev-services/store/mailbox.js'
import { PERSON } from './address.js'
import type { MailAcross } from './across.js'
import { MailRefused, type Mailbox } from './mailbox.js'
import type { MailTo, MailPort } from './port.js'

/*
 * The mail port on this computer (design §10): the caller's address is the host's, never one the call names, and a party is a
 * role or a session the MCP module already resolved. Mail to a session on another computer, to a parent there or to the person
 * working there goes through `MailAcross`, which writes it there or refuses it with nothing written.
 */

/** The caller as the host knows it: the session that started it here, whether a hub started it, and the app that did */
export type MailCaller = { askedBy: string | null; fromHub: boolean; app: string | null }

export type LocalMailHost = {
  caller(sessionId: string): MailCaller | undefined
  assistantAddress(): string | null
  address(sessionId: string): string
  across?: Pick<MailAcross, 'send' | 'foreign' | 'personTarget' | 'parentHost'>
}

export function localMail(mailbox: Mailbox, records: MailboxRecords, host: LocalMailHost): MailPort {
  const me = (caller: string) => host.address(caller)
  const far = async (caller: string, to: string, input: { text: string; needsReply: boolean; replyTo?: string; choices?: readonly string[]; choice?: number }) => {
    const across = host.across
    if (!across) throw new MailRefused({ why: 'cannot_write', to, reason: 'elsewhere' })
    const r = await across.send(caller, { to, text: input.text, needsReply: input.needsReply, ...(input.replyTo ? { replyTo: input.replyTo } : {}), ...(input.choices ? { choices: [...input.choices] } : {}), ...(input.choice !== undefined ? { choice: input.choice } : {}) })
    if (!r.ok) throw new MailRefused({ why: 'across', text: r.text })
    return { id: r.messageId, to: r.address ?? to }
  }
  /** Where `to` goes: an address here, or another computer (`far`) */
  const target = (caller: string, to: MailTo): { here: string; via?: string } | { far: string } => {
    if (typeof to === 'object') {
      const address = host.address(to.sessionId)
      return host.across?.foreign(address) ? { far: address } : { here: address }
    }
    if (to === 'assistant') {
      const a = host.assistantAddress()
      if (!a) throw new MailRefused({ why: 'cannot_write', to: 'assistant', reason: 'gone' })
      return { here: a, via: ROLE_VIA }
    }
    if (to === 'parent') {
      const c = host.caller(caller)
      if (c?.askedBy) return { here: host.address(c.askedBy) }
      if (c?.fromHub && host.across?.parentHost(caller)) return { far: 'parent' }
      throw new MailRefused({ why: 'no_parent', app: c?.app ?? null })
    }
    const hub = host.across?.personTarget(caller, host.caller(caller)?.fromHub ?? false)
    if (hub && 'address' in hub) return { far: hub.address }
    if (hub && 'refused' in hub) throw new MailRefused({ why: 'across', text: hub.refused.text })
    return { here: PERSON }
  }
  return {
    view: (caller) => mailbox.view(me(caller)),
    send: async (caller, input) => {
      const t = target(caller, input.to)
      if ('far' in t) return far(caller, t.far, input)
      const m = mailbox.send(me(caller), { ...input, to: t.here, ...(t.via ? { via: t.via } : {}) })
      return { id: m.id, to: t.here }
    },
    reply: async (caller, input) => {
      const answers = records.message(input.mailId.trim())
      const other = answers && answers.sender !== me(caller) ? answers.sender : undefined
      if (answers && other && host.across?.foreign(other) && records.recipient(answers.id, me(caller))) {
        const sent = await far(caller, other, { text: input.text, needsReply: false, replyTo: answers.id, ...(input.choice !== undefined ? { choice: input.choice } : {}) })
        return { ...sent, answers }
      }
      const r = mailbox.reply(me(caller), input)
      return { id: r.message.id, to: r.to, answers: r.answers }
    },
    handled: async (caller, mailId) => mailbox.handled(me(caller), mailId),
    read: async (caller, mailId) => mailbox.read(me(caller), mailId),
    unread: async (caller, fits) => mailbox.unread(me(caller), fits),
    find: async (caller, { sessionId, ...q }) => {
      if (sessionId === undefined) return mailbox.find(me(caller), q)
      const t = target(caller, { sessionId })
      if ('far' in t) throw new MailRefused({ why: 'across', text: `${sessionId} is on another computer, whose mail this computer does not keep.` })
      return mailbox.find(me(caller), { ...q, party: t.here })
    },
  }
}
