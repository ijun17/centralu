import { errorMessage } from '@cc/protocol'
import type { MailRow, MailboxRecords } from '../dev-services/store/mailbox.js'
import { ROLE_VIA } from '../dev-services/store/mailbox.js'
import { PERSON, isPerson } from './address.js'
import type { MailAcross } from './across.js'
import { MailRefused, type Handled, type MailItem, type Mailbox, type MailQuery, type MailRead } from './mailbox.js'
import type { MailReach } from './reach.js'
import type { SessionRefs } from './session-refs.js'
import { shortId } from '../tools/session-ref.js'

/*
 * One session's mailbox, as the `mail` tool calls it (#2633): the caller's address is the host's, never one the call names. A
 * party the call names is a role word or a session id the tool resolved; mail to a session on another computer, to a parent
 * there or to the person working there goes through `MailAcross`, which writes it there or refuses it with nothing written.
 */

/** A mail written: its id, the address it went to, and the computer it went to when not this one */
export type MailSent = { id: string; to: string; computer?: string }

/** What the `mail` tool reads and does for one session (tools/mail-tool.ts) */
export type MailOps = {
  /** The caller's address */
  me: string
  /** How a sentence names a party to the caller: its name and the id the caller writes it with (the person's are null) */
  party(address: string): { name: string; id: string } | null
  /** A project's name */
  projectName(projectId: string): string
  /** Whether the caller is the Assistant */
  assistant: boolean
  send(input: { to: string; text: string; needsReply: boolean; choices?: readonly string[] }): Promise<MailSent>
  reply(input: { mailId: string; text?: string; choice?: number }): Promise<MailSent & { answers: MailRow }>
  handled(mailId: string): Handled
  read(mailId: string): MailRead
  unread(): MailItem[]
  find(q: Omit<MailQuery, 'party'> & { sessionId?: string }): MailItem[]
}

/** The caller as the host knows it: its address, the session that started it here, and whether a hub started it */
export type MailCaller = { address: string; askedBy: string | null; fromHub: boolean; byApp: boolean }

export type SessionMailHost = {
  caller(sessionId: string): MailCaller | undefined
  assistantAddress(): string | null
  address(sessionId: string): string
  refs: Pick<SessionRefs, 'ref'>
  across?: Pick<MailAcross, 'send' | 'foreign' | 'personTarget' | 'parentHost'>
}

export function sessionMail(sessionId: string, mailbox: Mailbox, records: MailboxRecords, reach: MailReach, host: SessionMailHost): MailOps | undefined {
  const me = host.caller(sessionId)
  if (!me) return undefined
  const across = host.across
  const far = async (to: string, input: { text: string; needsReply: boolean; replyTo?: string; choices?: readonly string[]; choice?: number }): Promise<MailSent> => {
    if (!across) throw new MailRefused({ why: 'cannot_write', to, reason: 'elsewhere' })
    const r = await across.send(sessionId, { to, text: input.text, needsReply: input.needsReply, ...(input.replyTo ? { replyTo: input.replyTo } : {}), ...(input.choices ? { choices: [...input.choices] } : {}), ...(input.choice !== undefined ? { choice: input.choice } : {}) })
    if (!r.ok) throw new MailRefused({ why: 'across', text: r.text })
    return { id: r.messageId, to: r.address ?? to, computer: r.computer }
  }
  /** Where `to` goes: here (an address), or another computer (`far`) */
  const target = (to: string): { here: string; via?: string } | { far: string } => {
    const ref = host.refs.ref(sessionId, to)
    if ('role' in ref) {
      if (ref.role === 'assistant') {
        const a = host.assistantAddress()
        if (!a) throw new MailRefused({ why: 'cannot_write', to: 'assistant', reason: 'no_mailbox' })
        return { here: a, via: ROLE_VIA }
      }
      if (ref.role === 'parent') {
        if (me.askedBy) return { here: host.address(me.askedBy) }
        if (me.fromHub && across?.parentHost(sessionId)) return { far: 'parent' }
        throw new MailRefused({ why: 'no_parent', byApp: me.byApp })
      }
      const hub = across?.personTarget(sessionId, me.fromHub)
      if (hub && 'address' in hub) return { far: hub.address }
      if (hub && 'refused' in hub) throw new MailRefused({ why: 'across', text: hub.refused.text })
      return { here: PERSON }
    }
    if ('address' in ref) return across?.foreign(ref.address) ? { far: ref.address } : { here: ref.address }
    const [only] = ref.here
    if (only && ref.here.length === 1) return { here: host.address(only.id) }
    throw new MailRefused({ why: 'cannot_write', to, reason: 'bad_address' })
  }
  return {
    me: me.address,
    assistant: host.assistantAddress() === me.address,
    party: (address) => (isPerson(address) ? null : { name: reach.labelOf(address, me.address), id: shortId(reach.shownId(address, me.address)) }),
    projectName: (projectId) => reach.projectLabel(projectId),
    send: async (input) => {
      const t = target(input.to)
      if ('far' in t) return far(t.far, input)
      const m = mailbox.send(me.address, { ...input, to: t.here, ...(t.via ? { via: t.via } : {}) })
      return { id: m.id, to: t.here }
    },
    reply: async (input) => {
      const answers = records.message(input.mailId.trim())
      const other = answers && answers.sender !== me.address ? answers.sender : undefined
      if (answers && other && across?.foreign(other) && records.recipient(answers.id, me.address)) {
        // A pick with no words of its own says its choice's words, as a reply here does
        const words = input.text?.trim() ? input.text : input.choice ? (answers.choices?.[input.choice - 1] ?? '') : ''
        const sent = await far(other, { text: words, needsReply: false, replyTo: answers.id, ...(input.choice !== undefined ? { choice: input.choice } : {}) })
        return { ...sent, answers }
      }
      const r = mailbox.reply(me.address, input)
      return { id: r.message.id, to: r.to, answers: r.answers }
    },
    handled: (mailId) => mailbox.handled(me.address, mailId),
    read: (mailId) => mailbox.read(me.address, mailId),
    unread: () => mailbox.unread(me.address),
    find: ({ sessionId: party, ...q }) => mailbox.find(me.address, { ...q, ...(party ? { party: partyOf(party) } : {}) }),
  }

  function partyOf(id: string): string {
    const t = target(id)
    if ('far' in t) throw new MailRefused({ why: 'across', text: `${id} is on another computer, whose mail this computer does not keep.` })
    return t.here
  }
}

/** A call the mailbox could not do for a reason that is not a refusal: said as a fault */
export function mailFault(e: unknown): string {
  return `The mailbox could not do that: ${errorMessage(e)}`
}
