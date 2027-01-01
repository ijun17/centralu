import { HostMailParams, HubMailResult, errorMessage, oneLineText, type HubMailParams, displayName, type MailLater } from '@cc/protocol'
import { CENTRALU, PERSON, PERSON_ID, isPerson, isSessionId, parseAddress, sessionAddress } from '../kernel/address.js'
import { refusalReason } from './rules.js'
import { MailRefused, type Ending, type Refusal } from './port.js'
import { unreachable, type AcrossPeer, type AcrossSent, type Answer, type Kept } from './across-core.js'
import { endedOf, writeReply } from './kinds-across.js'
import { mayStandFor, noSession, onlyOne, otherMachineSession, partyShown, sideOf } from './across-ids.js'
import { later } from '../kernel/later.js'
import { SCHEDULED } from './mailbox.js'
import { firstLineOf } from '../kernel/quoting.js'
import type { MailRow } from '../dev-services/store/mailbox.js'
import type { AcrossFact } from '../kernel/across-fact.js'
import { AcrossReceipts } from './across-receipts.js'

type SendInput = { to: string; text: string; needsReply: boolean; replyTo?: string; ends?: boolean; choices?: string[]; choice?: number; later?: MailLater }
type Incoming = Omit<HubMailParams, 'sessionId' | 'name'>
type Fields = Omit<Kept, 'question' | 'text'>
type Way = { peer: AcrossPeer; method: 'host.mail' | 'hub.mail'; from: { hubId: string } | { machineId: string }; params(id: string, text: string): HostMailParams | HubMailParams }

const FOREIGN_ID = /^[^\s/]{1,120}\.m_[0-9A-Za-z]{10,40}$/

export class MailAcross extends AcrossReceipts {
  readonly refusedAway = later<(host: { id: string; name: string }, sessionId: string, to: string) => void>('the record of mail refused while a computer was away')

  async send(sessionId: string, input: SendInput): Promise<AcrossSent> {
    return this.sendFrom(this.d.mailbox.sessionAddress(sessionId), input)
  }

  tellHubs(text: (computer: string) => string, dedupeKey: string): void {
    for (const h of this.peers?.hubs?.() ?? []) this.d.mailbox.notice(sessionAddress(h.id, PERSON_ID), { body: text(this.selfName()), facts: {}, dedupeKey: `${dedupeKey}@${h.id}` })
  }

  personTarget(sessionId: string, fromHub: boolean): { address: string } | { several: true } | { refused: AcrossSent & { ok: false } } | null {
    const started = this.peers?.startingHub?.(sessionId) ?? null
    if (started) {
      if (this.peers?.hub?.(started.id)) return { address: sessionAddress(started.id, PERSON_ID) }
      const name = displayName(started.name, 120) || 'the computer that started this session'
      return { refused: { ok: false, why: 'link_down', said: { fact: 'unlinked', computer: name } } }
    }
    const hubs = this.peers?.hubs?.() ?? []
    const only = onlyOne(this.peers?.hubs?.() ?? [])
    if (only) return { address: sessionAddress(only.id, PERSON_ID) }
    if (fromHub) {
      return { refused: { ok: false, why: 'elsewhere', said: { fact: 'parent_unknown' } } }
    }
    return hubs.length > 1 ? { several: true } : null
  }

  shownAddress(word: string): { address: string; guess: boolean } | null {
    const dot = word.indexOf('.')
    const labelled = dot > 0 ? this.peers?.hubs?.().find((h) => h.label === word.slice(0, dot)) : undefined
    if (labelled) return { address: sessionAddress(labelled.id, word.slice(dot + 1)), guess: false }
    const only = onlyOne(this.peers?.hubs?.() ?? [])
    return only ? { address: sessionAddress(only.id, word), guess: true } : null
  }

  async sendFrom(sender: string, input: SendInput): Promise<AcrossSent> {
    if (!input.text.trim()) return { ok: false, why: 'empty', said: { fact: 'empty' } }
    const kept: Kept = {
      text: input.text,
      needsReply: input.needsReply,
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
      ...(input.replyTo && input.ends !== undefined ? { ends: input.ends } : {}),
      ...(input.choices?.length ? { choices: input.choices } : {}),
      ...(input.choice !== undefined ? { choice: input.choice } : {}),
      ...(input.later ? { later: input.later } : {}),
    }
    const sessionId = sessionIdOf(sender)
    if (input.to === 'parent') return sessionId ? this.toParent(sessionId, sender, kept) : { ok: false, why: 'bad_address', said: { fact: 'no_session' } }
    const unknownThere = this.scheduledHere(input)
    const way = this.way(sender, input.to, unknownThere ? { needsReply: kept.needsReply, ...(kept.choices ? { choices: kept.choices } : {}) } : kept)
    if ('why' in way) return { ok: false, ...way }
    if (!way.peer.reachable) {
      if (sessionId) this.refusedAway.peek()?.({ id: 'hubId' in way.from ? way.from.hubId : way.from.machineId, name: way.peer.name }, sessionId, partyShown(this.label(input.to, sender), this.d.reach.shownId(input.to, sender)))
      return unreachable(way.peer)
    }
    const id = this.idFor(sender, input.to, kept, way.peer.name)
    const text = unknownThere ? `About your schedule “${firstLineOf(unknownThere.body, 100)}”:\n\n${input.text}` : input.text
    const said = this.settle(id, await this.ask(way.peer, way.method, way.params(id, text)))
    const r = said.ok && unknownThere ? { ...said, ended: true } : said
    return this.wrote(sender, r.ok ? this.completed(input.to, r.address, way.from) : input.to, kept, way.peer.name, r)
  }

  private scheduledHere({ to, replyTo }: SendInput): MailRow | null {
    const m = replyTo === undefined ? undefined : this.d.records.messages.message(replyTo)
    return m && m.sender === to && m.origin === SCHEDULED ? m : null
  }

  private completed(named: string, answered: string, from: { hubId: string } | { machineId: string }): string {
    const here = 'hubId' in from ? this.fromHubNames(from.hubId, answered) : this.machineSession(from.machineId, answered)
    return mayStandFor(named, here) ? here : named
  }

  private machineSession(machineId: string, address: string): string {
    const p = parseAddress(address)
    const id = p?.kind === 'session' ? `${machineId}.${p.sessionId}` : null
    return id !== null && isSessionId(id) ? this.d.mailbox.sessionAddress(id) : address
  }

  private way(sender: string, to: string, fields: Fields): Way | { why: string; said: AcrossFact } {
    const route = this.route(to)
    if (!route || route.kind === 'here') return { why: 'bad_address', said: { fact: 'no_session' } }
    if (route.kind === 'machine') {
      const m = this.peers?.machine?.(route.machineId)
      if (!m) return { why: 'link_down', said: { fact: 'unlinked', computer: this.computers.get(route.machineId) ?? 'that computer' } }
      return {
        peer: m,
        method: 'host.mail',
        from: { machineId: route.machineId },
        params: (id, text) => ({ from: sender, name: `${sender === PERSON ? 'the person' : this.d.reach.labelOf(sender)} on ${this.selfName()}`, to: route.sessionId, ...fields, text, id }) satisfies HostMailParams,
      }
    }
    const sessionId = sessionIdOf(sender)
    if (!sessionId) return { why: 'not_allowed', said: { fact: 'no_session' } }
    const h = this.peers?.hub?.(route.hubId)
    if (!h) return { why: 'link_down', said: { fact: 'unlinked', computer: this.computers.get(route.hubId) ?? 'that computer' } }
    return {
      peer: h,
      method: 'hub.mail',
      from: { hubId: route.hubId },
      params: (id, text) => ({ sessionId, to: this.asHubNames(route.hubId, to), name: this.d.reach.labelOf(sender), ...fields, text, id }) satisfies HubMailParams,
    }
  }

  parentHost(sessionId: string): string | null {
    return this.startedBy(sessionId)?.id ?? null
  }

  private startedBy(sessionId: string): { id: string; name: string } | null {
    return this.peers?.startingHub?.(sessionId) ?? null
  }

  private async toParent(sessionId: string, sender: string, kept: Kept): Promise<AcrossSent> {
    const { question: _question, ...fields } = kept
    const started = this.startedBy(sessionId)
    if (!started) return { ok: false, why: 'elsewhere', said: { fact: 'parent_unknown' } }
    const h = this.peers?.hub?.(started.id)
    const name = h?.name ?? (displayName(started.name, 120) || 'the computer that started this session')
    if (!h) return { ok: false, why: 'link_down', said: { fact: 'unlinked', computer: name } }
    if (!h.reachable) {
      this.refusedAway.peek()?.({ id: started.id, name }, sessionId, 'your parent')
      return unreachable(h)
    }
    const id = this.idFor(sender, 'parent', kept, name)
    const r = this.settle(id, await this.ask(h, 'hub.mail', { sessionId, name: this.d.reach.labelOf(sender), ...fields, id } satisfies HubMailParams))
    if (!r.ok && (r.why === 'not_yours' || r.why === 'gone')) return { ok: false, why: 'gone', said: { fact: 'parent_gone', computer: name } }
    return this.wrote(sender, r.ok ? r.address : null, kept, name, r)
  }

  private wrote(sender: string, to: string | null, fields: Kept, computer: string, r: Answer): AcrossSent {
    if (!r.ok) return { ok: false, why: r.why, said: r.said }
    const address = to && this.route(to) && this.foreign(to) ? to : null
    let ended: Ending = { ended: null, withdrawn: [] }
    if (address) {
      this.names.set(address, `${r.to} on ${computer}`)
      if (!this.d.records.messages.message(r.messageId)) {
        try {
          this.d.mailbox.sentAcross(sender, { id: r.messageId, to: address, ...fields })
        } catch (e) {
          this.d.log?.(`[mail] the copy of ${r.messageId}, which ${computer} took, could not be kept here: ${errorMessage(e)}`)
        }
      }
    }
    if (address && fields.replyTo && fields.ends && r.ended && this.d.records.messages.message(r.messageId)) {
      ended = this.d.mailbox.answeredAcross(sender, r.messageId, fields.replyTo)
    }
    return { ok: true, messageId: r.messageId, to: r.to, address: address ?? '', computer, ...ended }
  }

  async fromMachine(machine: { id: string; name: string }, p: HubMailParams): Promise<HubMailResult> {
    this.computers.set(machine.id, machine.name)
    const sender = this.d.mailbox.sessionAddress(`${machine.id}.${p.sessionId}`)
    if (p.name) this.names.set(sender, `${displayName(p.name, 120)} on ${machine.name}`)
    const repeated = this.repeated(sender, p)
    if (repeated) return repeated
    let to: string
    if (p.to === undefined) {
      const parentId = this.peers?.parentOf?.(`${machine.id}.${p.sessionId}`)
      if (!parentId) return { ok: false, why: 'not_yours', text: `${this.selfName()} did not start this session.` }
      to = this.d.mailbox.sessionAddress(parentId)
    } else to = p.to
    if (to === PERSON) return this.take(sender, PERSON, p)
    if (this.route(to)?.kind === 'here') {
      const id = sessionIdOf(to) ?? to
      const other = otherMachineSession(this.peers?.machineSessionIds?.() ?? [], machine.id, id)
      const shared = this.shared(to) ?? (other === null ? null : this.d.mailbox.sessionAddress(other))
      if (shared === null) return noSession(this.selfName(), id)
      to = shared
    }
    const route = this.route(to)
    if (!route) return { ok: false, why: 'bad_address', text: `Not a mail address: ${JSON.stringify(oneLineText(to, 200))}` }
    if (route.kind === 'hub') return { ok: false, why: 'elsewhere', text: `That session is not on ${this.selfName()} or a machine it links.` }
    if (route.kind === 'machine') {
      if (route.machineId === machine.id) return { ok: false, why: 'bad_address', text: `That is a session on your own computer: write to it by its id, ${route.sessionId}.` }
      const m = this.peers?.machine?.(route.machineId)
      if (!m) return noSession(this.selfName(), `${route.machineId}.${route.sessionId}`)
      const r = await this.ask(m, 'host.mail', { from: sender, name: this.heardName(sender) ?? p.name, to: route.sessionId, text: p.text, ...pick(p) } satisfies HostMailParams)
      return r.ok
        ? { ok: true, messageId: r.messageId, to: `${r.to} on ${m.name}`, address: this.completed(to, r.address, { machineId: route.machineId }), ...endedOf(r) }
        : { ok: false, why: r.why, text: r.text ?? `${m.name} did not take it (${r.why}).` }
    }
    return this.take(sender, to, p)
  }

  async fromHub(hub: { id: string; name: string }, p: HostMailParams): Promise<HubMailResult> {
    this.computers.set(hub.id, hub.name)
    const from = p.from === CENTRALU ? CENTRALU : this.fromHubNames(hub.id, p.from)
    const party = parseAddress(from)
    if (from !== CENTRALU && (party?.kind !== 'session' || party.host !== hub.id)) return { ok: false, why: 'not_allowed', text: `${hub.name} may send mail only from its own side.` }
    if (from !== CENTRALU) this.names.set(from, p.name ? displayName(p.name, 200) : `a session on ${hub.name}`)
    const to = this.d.mailbox.sessionAddress(p.to)
    return this.take(from, this.shared(to) ?? to, p)
  }

  private async take(from: string, to: string, p: Incoming): Promise<HubMailResult> {
    const signedOut = p.notice || p.ends || isPerson(from) ? null : await this.d.signedOut(to)
    const repeated = this.repeated(from, p)
    if (repeated || !signedOut) return repeated ?? this.write(from, to, p)
    return { ok: false, why: 'signed_out', text: `${signedOut} is signed out on ${this.selfName()}, so ${this.label(to, from)} cannot read mail now, and nothing was written.` }
  }

  private repeated(from: string, p: { id?: string | undefined; to?: string | undefined }): HubMailResult | null {
    const had = p.id === undefined || from === CENTRALU ? undefined : this.d.records.messages.message(p.id)
    if (had?.sender !== from) return null
    const has = onlyOne(this.d.records.messages.recipients(had.id))?.recipient
    if (has === undefined || isPerson(has) !== isPerson(p.to ?? '')) return null
    return { ok: true, messageId: had.id, to: this.label(has, from), address: has, ended: this.d.records.replies.isAnswer(had) }
  }

  private shared(address: string): string | null {
    const party = parseAddress(address)
    if (party?.kind !== 'session' || !this.d.sharedId) return address
    const id = this.d.sharedId(party.sessionId)
    return id === null ? null : this.d.mailbox.sessionAddress(id)
  }

  private write(from: string, to: string, p: Incoming): HubMailResult {
    if (p.id !== undefined) {
      if (!FOREIGN_ID.test(p.id) || p.id.startsWith(`${this.d.hostId}.`)) return { ok: false, why: 'bad_value', text: `${oneLineText(p.id, 200)} is not an id another computer may give a message.` }
      if (this.d.records.messages.message(p.id)) return { ok: false, why: 'bad_value', text: `${oneLineText(p.id, 200)} is the id of another message on ${this.selfName()}.` }
    }
    if (p.replyTo !== undefined) this.adopt(p.replyTo, from)
    try {
      if (from === CENTRALU) {
        const m = this.d.mailbox.notice(to, { body: p.text, facts: {}, dedupeKey: p.id ? `across:${p.id}` : `across:${this.now()}:${Math.random().toString(36).slice(2, 10)}` })
        return { ok: true, messageId: m?.id ?? 'notice', to: this.d.reach.labelOf(to), address: to }
      }
      if (p.notice && to !== PERSON && !this.d.records.moves.sentToward(to, sideOf(from))) {
        return { ok: false, why: 'not_allowed', text: `${displayName(this.nameOf(from), 200)} may send a notice only to a session that mailed it, and ${this.label(to, from)} did not, so nothing was written.` }
      }
      const id = p.id ? { id: p.id } : {}
      if (p.replyTo && !p.notice) {
        const r = writeReply(this.d.mailbox, from, { ...p, replyTo: p.replyTo })
        return { ok: true, messageId: r.id, to: this.label(r.to), address: r.to, ended: r.ended }
      }
      const sent = this.d.mailbox.send(from, { to, text: p.text, needsReply: p.notice ? false : (p.needsReply ?? true), ...(p.choices ? { choices: p.choices } : {}), ...id })
      return { ok: true, messageId: sent.id, to: this.label(to), address: to }
    } catch (e) {
      const why = e instanceof MailRefused ? acrossWhy(e.refusal) : refusalReason(e)
      const lost = why === 'unknown_message' && p.replyTo !== undefined && !this.d.records.messages.message(p.replyTo)
      const text = why === 'gone'
        ?
          isPerson(from)
          ? `${this.label(to)} on ${this.selfName()} is in the session archive there or was deleted, so your answer was not sent.`
          : `${this.d.reach.shownId(to, from)} is gone from ${this.selfName()}: it is in the session archive there or deleted, so nothing was written.`
        : lost
        ? `${this.selfName()} has no record of ${oneLineText(p.replyTo ?? '', 200)}: it most likely reached you while the link failed during its sending, so ${this.selfName()} never kept its copy, and nothing was written. Send your answer again as a new message (without replying to that one), saying what it answers.`
        : e instanceof MailRefused
          ? `${this.selfName()} refused the message (${why ?? 'refused'}), so nothing was written.`
          : why
          ? errorMessage(e)
          : `${this.selfName()} could not take the message: ${oneLineText(errorMessage(e), 500)}`
      return { ok: false, why: why ?? 'failed', text: text.slice(0, 4000) }
    }
  }

  private nameOf(address: string): string {
    const r = this.route(address)
    if (!r) return JSON.stringify(oneLineText(address, 200))
    return r.kind === 'here' ? this.label(address) : (this.foreignName(address)?.name ?? this.d.reach.shownId(address))
  }
}

function pick(p: { needsReply?: boolean | undefined; replyTo?: string | undefined; ends?: boolean | undefined; notice?: boolean | undefined; id?: string | undefined; choices?: string[] | undefined; choice?: number | undefined; later?: MailLater | undefined }) {
  return { ...(p.needsReply !== undefined ? { needsReply: p.needsReply } : {}), ...(p.replyTo ? { replyTo: p.replyTo } : {}), ...(p.ends !== undefined ? { ends: p.ends } : {}), ...(p.notice ? { notice: true } : {}), ...(p.id ? { id: p.id } : {}), ...(p.choices ? { choices: p.choices } : {}), ...(p.choice !== undefined ? { choice: p.choice } : {}), ...(p.later ? { later: p.later } : {}) }
}

const sessionIdOf = (sender: string): string | null => {
  const party = parseAddress(sender)
  return party?.kind === 'session' ? party.sessionId : null
}

export function acrossWhy(r: Refusal): string {
  if (r.why === 'cannot_write') return r.reason
  if (r.why === 'bad_choices') return 'bad_value'
  return r.why === 'untrusted' ? 'untrusted_project' : r.why
}
