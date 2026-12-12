import type { MailMessages, MailRow } from '../dev-services/store/mailbox.js'
import { PERSON, isPerson } from '../kernel/address.js'
import { personLine, type PersonLine } from './frame.js'
import { kindRefusal } from './rules.js'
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
  records: Pick<MailMessages, 'message' | 'recipient' | 'recipients' | 'roleVia'>
  /** Absent when this host links no computer */
  across?: Pick<MailAcross, 'foreign' | 'personTarget' | 'parentHost' | 'shownAddress'>
  /** The line of a session's mail to the person in its own conversation (`MailSessions.note`) */
  note(sessionId: string, line: PersonLine): void
  /** The ask `reader` still owes `other`, in conversation `rootId` when given (`stillOwed`); the one above mail `mailId` (`owedAbove`) */
  stillOwed(reader: string, other: string, rootId?: string): MailRow | null
  owedAbove(reader: string, mailId: string): MailRow | null
  /** The label of the tool of a session here at `address` when it is signed out on this computer (`ToolSignIns.signedOut`), else null */
  signedOut(address: string): Promise<string | null>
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
      return { impl: local, to: a, via: host.records.roleVia }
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
    // Every agent's send and reply passes here, once the mailbox here or there took it: its line to the person (docs/plans/mail-kinds.md §4), and
    // the ask it still owes the other side (§1.3)
    send: async (caller, input) => {
      const wrong = kindRefusal(input.needsReply ? 'ask' : 'note', input)
      if (wrong) throw new MailRefused(wrong)
      const t = target(caller, input.to)
      // Its reader could not read it now, and nothing is kept for later (owner, #2813): refused, so the sender can tell the person
      const tool = t.impl === local ? await host.signedOut(t.to) : null
      if (tool) throw new MailRefused({ why: 'signed_out', to: t.to, tool })
      const sent = await t.impl.send(caller, { ...input, to: t.to, ...(t.via ? { via: t.via } : {}) })
      if (isPerson(sent.to)) host.note(caller, personLine(sent.id, input.text))
      return { ...sent, owed: host.stillOwed(me(caller), sent.to) }
    },
    reply: async (caller, input) => {
      const answers = host.records.message(input.mailId.trim())
      // A thread with a linked computer: mail from there the caller was sent, or the caller's own mail to there, is answered there (design §5.1)
      const mine = answers?.sender === me(caller)
      const far = answers && (mine ? host.records.recipients(answers.id).some((r) => across?.foreign(r.recipient)) : across?.foreign(answers.sender) && host.records.recipient(answers.id, me(caller)))
      const r = await (far ? remote : local).reply(caller, input)
      if (isPerson(r.to)) host.note(caller, personLine(r.id, r.text))
      const other = r.answers.sender === me(caller) ? r.to : r.answers.sender
      return { ...r, owed: input.kind === 'ask' ? host.owedAbove(me(caller), r.answers.id) : host.stillOwed(me(caller), other, r.answers.rootId) }
    },
    handled: local.handled,
    read: local.read,
    unread: local.unread,
    // The caller's mail with a party on a linked computer is kept here too (its copies), so a find is always this computer's
    find: async (caller, { sessionId, ...q }) => local.find(caller, sessionId === undefined ? q : { ...q, party: host.address(sessionId) }),
  }
}
