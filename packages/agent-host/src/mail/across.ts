import { HostMailParams, HubMailResult, errorMessage, oneLineText, type HubMailParams, displayName } from '@cc/protocol'
import { CENTRALU, PERSON, PERSON_ID, isPerson, isSessionId, parseAddress, sessionAddress } from '../kernel/address.js'
import { refusalReason } from './rules.js'
import { MailRefused, type Refusal } from './port.js'
import { completes, forPeer, unreachable, type AcrossPeer, type KindFields, type AcrossSent, type Answer, type Kept } from './across-core.js'
import type { AcrossFact } from '../kernel/across-fact.js'
import type { MailRow } from '../dev-services/store/mailbox.js'
import { AcrossReceipts } from './across-receipts.js'

/**
 * Mail across linked machines (docs/plans/linked-mail.md §5 to §8): every session reaches every other, on this computer or one
 * linked to it, both ways. **Names on the wire are the hub's:** a hub names a machine's session `session:<hub id>/<machine
 * id>.<id>`; a machine names everything on the hub's side the same way and reads `session:<hub id>/<its id there>.<id>` as its
 * own. **The recipient's host writes the message**, with its checks and guards; the sender's host writes its copy under the
 * same id (which it picked) once that host answered or showed it has the message. A refusal writes nothing anywhere; a
 * send whose answer was lost goes again under its id (`unsure`); a send while the link is down is refused (`unreachable`).
 * **Receipts** go back as the state of the rows (`*.mailRows`), merged forward only. A host may be a hub and a machine at
 * once: which one an address calls on is read off the address.
 */

/** A send across: its fields */
type SendInput = { to: string; text: string; needsReply: boolean; replyTo?: string; ends?: boolean; choices?: string[]; choice?: number }
/** The fields of a send that cross, but its words, which `Way.params` takes */
type Fields = Omit<Kept, 'question' | 'text'>
/** How a send reaches the other side (`MailAcross.way`) */
type Way = { peer: AcrossPeer; method: 'host.mail' | 'hub.mail'; from: { hubId: string } | { machineId: string }; params(id: string, text: string): HostMailParams | HubMailParams }

/** A message id another host picked: its host's id and a ulid (`messageIdOf`), never one of this host's */
const FOREIGN_ID = /^[^\s/]{1,120}\.m_[0-9A-Za-z]{10,40}$/

export class MailAcross extends AcrossReceipts {
  // ── Sending from here ──

  /**
   * A session's message to a session on another host (`to`: an address, or `parent` for a session a hub started here).
   * The other host writes it or refuses it; only then is the copy written here. Nothing is written when it is refused
   */
  async send(sessionId: string, input: SendInput): Promise<AcrossSent> {
    return this.sendFrom(this.d.mailbox.sessionAddress(sessionId), input)
  }

  /**
   * Mail an earlier build held for its link (`held = 'link'`) never goes: nothing sends held mail now (design §9), and none is sent again. Each
   * sender is told once, in one notice so many wake it once, and the rows are marked told. Run once, as the mail starts
   */
  tellUnsent(): void {
    const rows = this.d.records.delivery.linkHeldUntold()
    const unsent = new Map<string, { id: string; name: string }[]>()
    for (const row of rows) {
      const m = this.d.records.messages.message(row.messageId)
      if (m) unsent.set(m.sender, [...(unsent.get(m.sender) ?? []), { id: m.id, name: displayName(this.nameOf(row.recipient), 200) }])
    }
    this.d.records.delivery.markLinkHeldTold(rows, this.now())
    for (const [sender, mail] of unsent) {
      const ids = mail.map((t) => t.id)
      this.d.mailbox.notice(sender, { body: this.d.mailbox.texts.notArrived(mail), facts: { notArrived: { messages: ids } }, dedupeKey: `not-arrived:${ids[0]}` })
    }
  }

  /**
   * On a machine: where its session's mail to the person goes. The person works in the window of the hub that links this
   * computer, so it goes to the hub's person: the hub that started the session, else the one hub that offers mail here. Null
   * when it stays on this computer: no hub links it (or none has offered since this host started), or several do and none
   * started the session (`several`), where a guess would put it before the person in a window they may not read. A session a
   * hub started whose hub is not linked now is refused at once, as all mail across is
   */
  personTarget(sessionId: string, fromHub: boolean): { address: string } | { several: true } | { refused: AcrossSent & { ok: false } } | null {
    const started = this.peers?.startingHub?.(sessionId) ?? null
    if (started) {
      if (this.peers?.hub?.(started.id)) return { address: sessionAddress(started.id, PERSON_ID) }
      const name = displayName(started.name, 120) || 'the computer that started this session'
      return { refused: { ok: false, why: 'link_down', said: { fact: 'unlinked', computer: name } } }
    }
    const hubs = this.peers?.hubs?.() ?? []
    const [only] = hubs
    if (only && hubs.length === 1) return { address: sessionAddress(only.id, PERSON_ID) }
    // Started by a hub before this computer recorded which: mail to the person written here is never seen there
    if (fromHub) {
      return { refused: { ok: false, why: 'elsewhere', said: { fact: 'parent_unknown' } } }
    }
    return hubs.length > 1 ? { several: true } : null
  }

  /** The address `<label>.<id>` names: a session of the hub that links this computer under that label, or null (design §0C, a shown id reads back) */
  shownAddress(word: string): string | null {
    const dot = word.indexOf('.')
    const hub = dot > 0 ? this.peers?.hubs?.().find((h) => h.label === word.slice(0, dot)) : undefined
    return hub ? sessionAddress(hub.id, word.slice(dot + 1)) : null
  }

  /** `send` from any sender here: a session, or on a hub the person, whose answer in the Inbox goes to a machine's session that wrote to them (#1987) */
  async sendFrom(sender: string, input: SendInput): Promise<AcrossSent> {
    if (!input.text.trim()) return { ok: false, why: 'empty', said: { fact: 'empty' } }
    const kept: Kept = {
      text: input.text,
      needsReply: input.needsReply,
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
      ...(input.replyTo && input.ends !== undefined ? { ends: input.ends } : {}),
      // None given and an empty list are one: the mailbox writes both as a mail without choices (`Mailbox.send`)
      ...(input.choices?.length ? { choices: input.choices } : {}),
      ...(input.choice !== undefined ? { choice: input.choice } : {}),
    }
    const sessionId = sessionIdOf(sender)
    if (input.to === 'parent') return sessionId ? this.toParent(sessionId, sender, kept) : { ok: false, why: 'bad_address', said: { fact: 'no_session' } }
    const way = this.way(sender, input.to, kept)
    if ('why' in way) return { ok: false, ...way }
    if (!way.peer.reachable) return unreachable(way.peer)
    const id = this.idFor(sender, input.to, kept, way.peer.name)
    const r = this.settle(id, await this.ask(way.peer, way.method, way.params(id, input.text)))
    return this.wrote(sender, r.ok ? this.completed(input.to, r.address, way.from) : input.to, kept, way.peer.name, r)
  }

  /**
   * The session `named` names, as the host that has it answered (`HubMailResult.address`, in `from`'s names), so one session
   * has one address on both sides: a short id the sender used is completed there, never here, and a copy kept under the
   * short one matched no reply or receipt from that side (#2703). Anything but the same session, its id completed, is `named`
   */
  private completed(named: string, answered: string, from: { hubId: string } | { machineId: string }): string {
    const here = 'hubId' in from ? this.fromHubNames(from.hubId, answered) : this.machineSession(from.machineId, answered)
    return completes(named, here) ? here : named
  }

  /** On a hub, a session address machine `machineId` gives in its own names, as this hub names it (`<machine>.<id>`) */
  private machineSession(machineId: string, address: string): string {
    const p = parseAddress(address)
    const id = p?.kind === 'session' ? `${machineId}.${p.sessionId}` : null
    return id !== null && isSessionId(id) ? this.d.mailbox.sessionAddress(id) : address
  }

  /**
   * How mail from `sender` reaches `to` on another host: the side it is on, the call, and its params under an id and with the words that go. Or why
   * it cannot, with nothing written
   */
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
        // The machine shows the sender as it reads here, with this computer's name
        params: (id, text) => ({ from: sender, name: `${sender === PERSON ? 'the person' : this.d.reach.labelOf(sender)} on ${this.selfName()}`, to: route.sessionId, ...this.forPeer({ ...fields, text }, m), id }) satisfies HostMailParams,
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
      params: (id, text) => ({ sessionId, to: this.asHubNames(route.hubId, to), name: this.d.reach.labelOf(sender), ...this.forPeer({ ...fields, text }, h), id }) satisfies HubMailParams,
    }
  }

  /** The computer whose session `parent` names for a session a hub started here (`startingHub`), or null: the giver of its tasks from there (#2357) */
  parentHost(sessionId: string): string | null {
    return this.startedBy(sessionId)?.id ?? null
  }

  /** The hub that started a session here, as recorded with the session (`startingHub`), or null */
  private startedBy(sessionId: string): { id: string; name: string } | null {
    return this.peers?.startingHub?.(sessionId) ?? null
  }

  /** A session a hub started here, to the session there that started it: through that hub only, which knows who that is */
  private async toParent(sessionId: string, sender: string, kept: Kept): Promise<AcrossSent> {
    const { question: _question, ...fields } = kept
    const started = this.startedBy(sessionId)
    if (!started) return { ok: false, why: 'elsewhere', said: { fact: 'parent_unknown' } }
    const h = this.peers?.hub?.(started.id)
    const name = h?.name ?? (displayName(started.name, 120) || 'the computer that started this session')
    if (!h) return { ok: false, why: 'link_down', said: { fact: 'unlinked', computer: name } }
    // Its address there is the hub's to say: a second send of the same words reuses the id, and the hub takes it as the one it has
    const id = this.idFor(sender, 'parent', kept, name)
    const r = this.settle(id, await this.ask(h, 'hub.mail', { sessionId, name: this.d.reach.labelOf(sender), ...this.forPeer(fields, h), id } satisfies HubMailParams))
    if (!r.ok && (r.why === 'not_yours' || r.why === 'gone')) return { ok: false, why: 'gone', said: { fact: 'parent_gone', computer: name } }
    return this.wrote(sender, r.ok ? r.address : null, kept, name, r)
  }

  /** The other host's answer: on success the copy is written here, under its id */
  private wrote(sender: string, to: string | null, fields: Kept, computer: string, r: Answer): AcrossSent {
    if (!r.ok) return { ok: false, why: r.why, said: r.said }
    const address = to && this.route(to) && this.foreign(to) ? to : null
    let ended: { ended: MailRow | null; withdrawn: MailRow[] } = { ended: null, withdrawn: [] }
    if (address) {
      this.names.set(address, `${r.to} on ${computer}`)
      // Kept already: the other side's row of it came while the answer was on its way
      if (!this.d.records.messages.message(r.messageId)) {
        try {
          this.d.mailbox.sentAcross(sender, { id: r.messageId, to: address, ...fields })
        } catch (e) {
          // It arrived there: the copy is what this side lacks, said in the log, never as a failed send
          this.d.log?.(`[mail] the copy of ${r.messageId}, which ${computer} took, could not be kept here: ${errorMessage(e)}`)
        }
      }
    }
    // An answer ends its ask here only as the other side said, whoever kept the copy (docs/plans/mail-kinds.md §5)
    if (address && fields.replyTo && fields.ends !== false && r.ended !== false && this.d.records.messages.message(r.messageId)) {
      ended = this.d.mailbox.answeredAcross(sender, r.messageId, fields.replyTo)
    }
    return { ok: true, messageId: r.messageId, to: r.to, address: address ?? '', computer, ...ended }
  }

  /** `forPeer` for this peer: whether a reply carries choices is read off this side's copy of what it answers */
  private forPeer<F extends KindFields>(f: F, peer: AcrossPeer) {
    const { text, replyTo, ends, choice, ...rest } = f
    return { ...rest, ...forPeer({ text, replyTo, ends, choice }, peer.kinds, (id) => Boolean(this.d.records.messages.message(id)?.choices)) }
  }

  // ── Taking from the other side ──

  /**
   * On a hub: a machine's `hub.mail`. The sender is that machine's session, qualified with the link's machine id and never
   * with anything the call says. `to` absent is the session here that started it; an address here is written here; a
   * session of another machine is passed on to it, and the answer is that machine's
   */
  async fromMachine(machine: { id: string; name: string }, p: HubMailParams): Promise<HubMailResult> {
    this.computers.set(machine.id, machine.name)
    const sender = this.d.mailbox.sessionAddress(`${machine.id}.${p.sessionId}`)
    if (p.name) this.names.set(sender, `${displayName(p.name, 120)} on ${machine.name}`)
    // A machine's notice is its Centralu's, read as that computer's words (`write`)
    else if (p.notice && p.sessionId === CENTRALU) this.names.set(sender, `Centralu on ${machine.name}`)
    let to: string
    if (p.to === undefined) {
      const parentId = this.peers?.parentOf?.(`${machine.id}.${p.sessionId}`)
      // Another hub may have started it
      if (!parentId) return { ok: false, why: 'not_yours', text: `${this.selfName()} did not start this session.` }
      to = this.d.mailbox.sessionAddress(parentId)
    } else to = p.to
    // To the person, who works in this hub's window (#1987)
    if (to === PERSON) return this.write(sender, PERSON, p)
    const route = this.route(to)
    if (!route) return { ok: false, why: 'bad_address', text: `Not a mail address: ${JSON.stringify(oneLineText(to, 200))}` }
    // A session here by its id as the machine shows it, whole or short
    if (route.kind === 'here') to = this.shared(to)
    if (route.kind === 'hub') return { ok: false, why: 'elsewhere', text: `That session is not on ${this.selfName()} or a machine it links.` }
    if (route.kind === 'machine') {
      if (route.machineId === machine.id) return { ok: false, why: 'bad_address', text: `That is a session on your own computer: write to it by its id, ${route.sessionId}.` }
      const m = this.peers?.machine?.(route.machineId)
      if (!m) return { ok: false, why: 'link_down', text: `No machine linked to ${this.selfName()} now goes by ${route.machineId}, and no computer that links yours does either, so nothing was sent.` }
      const r = await this.ask(m, 'host.mail', { from: sender, name: this.names.get(sender) ?? p.name, to: route.sessionId, ...this.forPeer({ text: p.text, ...pick(p) }, m) } satisfies HostMailParams)
      return r.ok
        ? { ok: true, messageId: r.messageId, to: `${r.to} on ${m.name}`, address: this.completed(to, r.address, { machineId: route.machineId }), ...(r.ended !== undefined ? { ended: r.ended } : {}) }
        : { ok: false, why: r.why, text: r.text ?? `${m.name} did not take it (${r.why}).` }
    }
    return this.write(sender, to, p)
  }

  /**
   * On a machine: a hub's `host.mail`, from the hub that offered on this connection (`hub`). `from` must be on that hub's
   * side; `to` is a session of this host
   */
  fromHub(hub: { id: string; name: string }, p: HostMailParams): HubMailResult {
    this.computers.set(hub.id, hub.name)
    const from = p.from === CENTRALU ? CENTRALU : this.fromHubNames(hub.id, p.from)
    const party = parseAddress(from)
    if (from !== CENTRALU && (party?.kind !== 'session' || party.host !== hub.id)) return { ok: false, why: 'not_allowed', text: `${hub.name} may send mail only from its own side.` }
    // The hub names the sender with its computer (`<name> on <computer>`)
    if (from !== CENTRALU) this.names.set(from, p.name ? displayName(p.name, 200) : `a session on ${hub.name}`)
    const to = this.shared(this.d.mailbox.sessionAddress(p.to))
    return this.write(from, to, p)
  }

  /** A session address here as the other side wrote it, its id whole or short, as the session's own address */
  private shared(address: string): string {
    const party = parseAddress(address)
    return party?.kind === 'session' && this.d.sharedId ? this.d.mailbox.sessionAddress(this.d.sharedId(party.sessionId)) : address
  }

  /**
   * The message written here, by this host's one send and its guards; or its refusal, nothing written. Only `from` set to
   * Centralu, which `fromHub` alone passes (a hub writes its own notices on the machines it links), is written as a notice
   * of Centralu's. A notice from the other side's session or machine is that side's message, never Centralu's, and is
   * taken only for a session here that mailed that side: the "no longer watched" notice it passes on is about such mail.
   */
  private write(
    from: string,
    to: string,
    p: { text: string; needsReply?: boolean | undefined; replyTo?: string | undefined; ends?: boolean | undefined; notice?: boolean | undefined; id?: string | undefined; choices?: string[] | undefined; choice?: number | undefined },
  ): HubMailResult {
    if (p.id !== undefined) {
      if (!FOREIGN_ID.test(p.id) || p.id.startsWith(`${this.d.hostId}.`)) return { ok: false, why: 'bad_value', text: `${oneLineText(p.id, 200)} is not an id another computer may give a message.` }
      // Sent again after its answer was lost: the message written then is this one
      const had = this.d.records.messages.message(p.id)
      if (had) {
        if (had.sender === from && this.d.records.messages.recipient(p.id, to)) return { ok: true, messageId: p.id, to: this.label(to, from), address: to, ended: this.d.records.replies.isAnswer(had) }
        return { ok: false, why: 'bad_value', text: `${oneLineText(p.id, 200)} is the id of another message on ${this.selfName()}.` }
      }
    }
    // A reply to a message this side sent while the answer was lost: its copy is kept now
    if (p.replyTo !== undefined) this.adopt(p.replyTo, from)
    try {
      if (from === CENTRALU) {
        // A notice passed again after its answer was lost is the one written then (its id, `pass`)
        const m = this.d.mailbox.notice(to, { body: p.text, facts: {}, dedupeKey: p.id ? `across:${p.id}` : `across:${this.now()}:${Math.random().toString(36).slice(2, 10)}` })
        return { ok: true, messageId: m?.id ?? 'notice', to: this.d.reach.labelOf(to), address: to }
      }
      if (p.notice && !this.d.records.moves.sentToward(to, sideOf(from))) {
        return { ok: false, why: 'not_allowed', text: `${displayName(this.nameOf(from), 200)} may send a notice only to a session that mailed it, and ${this.label(to, from)} did not, so nothing was written.` }
      }
      const id = p.id ? { id: p.id } : {}
      if (p.replyTo && !p.notice) {
        // The kind from the wire (docs/plans/mail-kinds.md §5): `ends` absent is an answer, as every older reply was; an older peer's choice 0 is words
        const kind = p.ends !== false ? 'answer' : p.needsReply ? 'ask' : 'note'
        const choice = p.choice !== undefined && p.choice > 0 ? { choice: p.choice } : {}
        const r = this.d.mailbox.reply(from, { mailId: p.replyTo, kind, text: p.text, ...choice, ...(kind === 'ask' && p.choices ? { choices: p.choices } : {}), ...id })
        return { ok: true, messageId: r.message.id, to: this.label(to), address: to, ended: r.ended !== null }
      }
      const sent = this.d.mailbox.send(from, { to, text: p.text, needsReply: p.notice ? false : (p.needsReply ?? true), ...(p.choices ? { choices: p.choices } : {}), ...id })
      return { ok: true, messageId: sent.id, to: this.label(to), address: to }
    } catch (e) {
      const why = e instanceof MailRefused ? acrossWhy(e.refusal) : refusalReason(e)
      // A reply to a message this side never kept: one that arrived there while the link failed during its send
      const lost = why === 'unknown_message' && p.replyTo !== undefined && !this.d.records.messages.message(p.replyTo)
      const text = why === 'gone'
        ? // The service names the session by this host's id, which the sender never used; the person reads it by its name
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
      // The wire's own limit on a refusal's text (`HubMailResult`, protocol/src/machines-hub.ts): the answer is read only if it fits
      return { ok: false, why: why ?? 'failed', text: text.slice(0, 4000) }
    }
  }

  /** A session by its name, here or on the other side, as a refusal names it; an address that is no session, quoted */
  private nameOf(address: string): string {
    const r = this.route(address)
    if (!r) return JSON.stringify(oneLineText(address, 200))
    return r.kind === 'here' ? this.label(address) : (this.foreignName(address)?.name ?? this.d.reach.shownId(address))
  }
}

/**
 * The side of a link an address of another host's session is on, as a prefix of the addresses there: a linked machine's
 * sessions (`session:<hub>/<machine>.`), or a hub's own (`session:<hub>/`)
 */
function sideOf(address: string): string {
  const p = parseAddress(address)
  if (p?.kind !== 'session') return address
  const dot = p.sessionId.indexOf('.')
  return dot < 0 ? `session:${p.host}/` : `session:${p.host}/${p.sessionId.slice(0, dot + 1)}`
}

function pick(p: { needsReply?: boolean | undefined; replyTo?: string | undefined; ends?: boolean | undefined; notice?: boolean | undefined; id?: string | undefined; choices?: string[] | undefined; choice?: number | undefined }) {
  return { ...(p.needsReply !== undefined ? { needsReply: p.needsReply } : {}), ...(p.replyTo ? { replyTo: p.replyTo } : {}), ...(p.ends !== undefined ? { ends: p.ends } : {}), ...(p.notice ? { notice: true } : {}), ...(p.id ? { id: p.id } : {}), ...(p.choices ? { choices: p.choices } : {}), ...(p.choice !== undefined ? { choice: p.choice } : {}) }
}

const sessionIdOf = (sender: string): string | null => {
  const party = parseAddress(sender)
  return party?.kind === 'session' ? party.sessionId : null
}

/** A mailbox refusal in the word that crosses a link (`HubMailResult.why`) */
function acrossWhy(r: Refusal): string {
  if (r.why === 'cannot_write') return r.reason
  return r.why === 'untrusted' ? 'untrusted_project' : r.why
}
