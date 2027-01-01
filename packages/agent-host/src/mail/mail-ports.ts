import type { MailMessages, MailRow } from '../dev-services/store/mailbox.js'
import { PERSON, PERSON_ID, sessionAddress } from '../kernel/address.js'
import { sentLine, type NotedLine } from './frame.js'
import { kindRefusal } from './rules.js'
import type { MailAcross } from './across.js'
import type { LocalMail } from './local-mail.js'
import { MailRefused } from './port.js'
import type { MailImpl, MailPort, MailTo, ReplyInput, SendPort } from './port.js'

const NOT_THERE = new Set(['unknown_session', 'bad_address'])

export type MailCaller = { askedBy: string | null; fromHub: boolean; app: string | null }

export type MailPortsHost = {
  caller(sessionId: string): MailCaller | undefined
  assistantAddress(): string | null
  address(sessionId: string): string
  records: Pick<MailMessages, 'message' | 'recipient' | 'recipients' | 'roleVia'>
  across?: Pick<MailAcross, 'foreign' | 'personTarget' | 'parentHost' | 'shownAddress' | 'away' | 'computerOf'>
  note(sessionId: string, line: NotedLine): void
  stillOwed(reader: string, other: string, rootId?: string): MailRow | null
  owedAbove(reader: string, mailId: string): MailRow | null
  answersLater(reader: string, askId: string): void
  now(): number
  signedOut(address: string): Promise<string | null>
}

export function mailPorts(local: LocalMail, remote: MailImpl, host: MailPortsHost): Omit<MailPort, 'schedules'> & SendPort {
  const across = host.across
  const me = (caller: string) => host.address(caller)
  const target = (caller: string, to: MailTo): { impl: MailImpl; to: string; via?: string; guessed?: string } => {
    if (typeof to === 'object' && 'shownId' in to) {
      const shown = across?.shownAddress(to.shownId)
      if (!shown) throw new MailRefused({ why: 'unknown_session', word: to.shownId })
      return { impl: remote, to: shown.address, ...(shown.guess ? { guessed: to.shownId } : {}) }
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
  const signedIn = async (to: string): Promise<void> => {
    const tool = await host.signedOut(to)
    if (tool) throw new MailRefused({ why: 'signed_out', to, tool })
  }
  const laterReply = (reader: string, input: ReplyInput): ReplyInput => {
    if (input.kind !== 'note') throw new MailRefused({ why: 'later_note' })
    const ask = host.owedAbove(reader, input.mailId.trim())
    if (!ask) throw new MailRefused({ why: 'later_ask', mailId: input.mailId.trim() })
    const until = host.now() + (input.later ?? 0) * 60_000
    return { ...input, mailId: ask.id, laterMark: { until, clock: new Date(until).toTimeString().slice(0, 5) } }
  }
  return {
    view: local.view,
    reaches: (caller, to) => target(caller, to).to,
    awayFrom: (caller, named) => {
      const { to } = target(caller, named)
      const hub = to === 'parent' ? across?.parentHost(caller) : null
      const address = hub ? sessionAddress(hub, PERSON_ID) : to
      return across?.away(address) ? new MailRefused({ why: 'across', to, said: { fact: 'away', computer: across.computerOf(address) ?? 'that computer' } }) : null
    },
    send: async (caller, input) => {
      const wrong = kindRefusal(input.needsReply ? 'ask' : 'note', input)
      if (wrong) throw new MailRefused(wrong)
      const t = target(caller, input.to)
      if (t.impl === local) await signedIn(t.to)
      const sent = await t.impl.send(caller, { ...input, to: t.to, ...(t.via ? { via: t.via } : {}) }).catch((e: unknown) => {
        throw t.guessed !== undefined && e instanceof MailRefused && e.refusal.why === 'across' && e.refusal.said.fact === 'refused' && NOT_THERE.has(e.refusal.said.why) ? new MailRefused({ why: 'unknown_session', word: t.guessed }) : e
      })
      host.note(caller, sentLine(sent.id))
      return { ...sent, owed: host.stillOwed(me(caller), sent.to) }
    },
    reply: async (caller, given) => {
      const input = given.later === undefined ? given : laterReply(me(caller), given)
      const answers = host.records.message(input.mailId.trim())
      const mine = answers?.sender === me(caller)
      const far = answers && (mine ? host.records.recipients(answers.id).some((r) => across?.foreign(r.recipient)) : across?.foreign(answers.sender) && host.records.recipient(answers.id, me(caller)))
      if (!far && input.kind !== 'answer') await signedIn(local.replyGoesTo(caller, input))
      const r = await (far ? remote : local).reply(caller, input)
      if (input.laterMark) host.answersLater(me(caller), r.answers.id)
      host.note(caller, sentLine(r.id))
      const other = r.answers.sender === me(caller) ? r.to : r.answers.sender
      return { ...r, ...(input.laterMark ? { later: input.laterMark } : {}), owed: input.kind === 'ask' ? host.owedAbove(me(caller), r.answers.id) : host.stillOwed(me(caller), other, r.answers.rootId) }
    },
    handled: local.handled,
    read: local.read,
    unread: local.unread,
    find: async (caller, { sessionId, ...q }) => local.find(caller, sessionId === undefined ? q : { ...q, party: host.address(sessionId) }),
  }
}
