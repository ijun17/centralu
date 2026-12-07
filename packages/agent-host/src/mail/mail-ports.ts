import type { MailboxRecords } from '../dev-services/store/mailbox.js'
import { ROLE_VIA } from '../dev-services/store/mailbox.js'
import { PERSON } from '../kernel/address.js'
import type { MailAcross } from './across.js'
import type { LocalMail } from './local-mail.js'
import { MailRefused } from './port.js'
import type { MailImpl, MailPort, MailTo } from './port.js'

/** The caller as the host knows it: the session that started it here, whether a hub started it, and the app that did */
export type MailCaller = { askedBy: string | null; fromHub: boolean; app: string | null }

/** What picking the implementation reads: the caller, the roles' addresses, and where the links put a party */
export type MailPortsHost = {
  caller(sessionId: string): MailCaller | undefined
  assistantAddress(): string | null
  address(sessionId: string): string
  records: Pick<MailboxRecords, 'message' | 'recipient' | 'recipients'>
  /** Absent when this host links no computer */
  across?: Pick<MailAcross, 'foreign' | 'personTarget' | 'parentHost' | 'shownAddress'>
}

/**
 * The one mailbox port the MCP module calls (design §10), over its two implementations: mail to a party on a linked computer (a
 * session there, a hub's session that started the caller, the person who works on the hub) is the remote one's, any other this
 * computer's. A reply goes where the mail it answers came from
 */
export function mailPorts(local: LocalMail, remote: MailImpl, host: MailPortsHost): MailPort {
  const across = host.across
  const me = (caller: string) => host.address(caller)
  /** Where `to` goes: an address and the implementation that writes it */
  const target = (caller: string, to: MailTo): { impl: MailImpl; to: string; via?: string } => {
    if (typeof to === 'object' && 'shownId' in to) {
      const address = across?.shownAddress(to.shownId)
      if (!address) throw new MailRefused({ why: 'unknown_session', word: to.shownId })
      return { impl: remote, to: address }
    }
    if (typeof to === 'object') {
      const address = host.address(to.sessionId)
      return { impl: across?.foreign(address) ? remote : local, to: address }
    }
    if (to === 'assistant') {
      const a = host.assistantAddress()
      if (!a) throw new MailRefused({ why: 'cannot_write', to: 'assistant', reason: 'gone' })
      return { impl: local, to: a, via: ROLE_VIA }
    }
    if (to === 'parent') {
      const c = host.caller(caller)
      if (c?.askedBy) return { impl: local, to: host.address(c.askedBy) }
      if (c?.fromHub && across?.parentHost(caller)) return { impl: remote, to: 'parent' }
      throw new MailRefused({ why: 'no_parent', app: c?.app ?? null })
    }
    const hub = across?.personTarget(caller, host.caller(caller)?.fromHub ?? false)
    if (hub && 'address' in hub) return { impl: remote, to: hub.address }
    if (hub && 'refused' in hub) throw new MailRefused({ why: 'across', to: PERSON, said: hub.refused.said })
    return { impl: local, to: PERSON }
  }
  return {
    view: local.view,
    send: async (caller, input) => {
      const t = target(caller, input.to)
      return t.impl.send(caller, { ...input, to: t.to, ...(t.via ? { via: t.via } : {}) })
    },
    reply: async (caller, input) => {
      const answers = host.records.message(input.mailId.trim())
      // A thread with a linked computer: mail from there the caller was sent, or the caller's own mail to there, is answered there (design §5.1)
      const mine = answers?.sender === me(caller)
      const far = answers && (mine ? host.records.recipients(answers.id).some((r) => across?.foreign(r.recipient)) : across?.foreign(answers.sender) && host.records.recipient(answers.id, me(caller)))
      return (far ? remote : local).reply(caller, input)
    },
    handled: local.handled,
    read: local.read,
    unread: local.unread,
    // The caller's mail with a party on a linked computer is kept here too (its copies), so a find is always this computer's
    find: async (caller, { sessionId, ...q }) => local.find(caller, sessionId === undefined ? q : { ...q, party: host.address(sessionId) }),
  }
}
