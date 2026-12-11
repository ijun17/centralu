import { HubMailResult, displayName, errorMessage, oneLineText } from '@cc/protocol'
import type { MailRow, MailStore } from '../dev-services/store/mailbox.js'
import { isPeerAnswer, reasonWord } from '../kernel/rpc-error.js'
import { withoutStop } from '../kernel/tool-answers.js'
import { PERSON, PERSON_ID, inHubTerms, isSessionId, parseAddress, sessionAddress } from '../kernel/address.js'
import { idCompletes } from '../kernel/session-ref.js'
import type { FoundEntry } from './find.js'
import type { MailReach } from './reach.js'
import type { Mailbox } from './mailbox.js'
import type { RefComputers } from './shown-ids.js'
import type { AcrossFact } from '../kernel/across-fact.js'
import { DAY_MS } from '../kernel/time-constants.js'

/**
 * What mail across a link (`MailAcross`, across.ts) is built on: where an address is and how the other side names it, the one call to the other side and
 * its failure in the sender's words, and the sends from here whose answer did not come back (`unsure`), kept by their id
 */

/**
 * What a send across came to: the message id on both sides, the recipient's name and computer, and for an answer the ask it ended here
 * and the sender's asks that ended with it (`Mailbox.sentAcross`); or why not, with nothing written
 */
export type AcrossSent =
  | { ok: true; messageId: string; to: string; address: string; computer: string; ended: MailRow | null; withdrawn: MailRow[] }
  | { ok: false; why: string; said: AcrossFact }

/** One side of a link this host calls: a hub that offered on a connection here, or a machine this hub links */
export type AcrossPeer = {
  name: string
  /** Connected now */
  reachable: boolean
  /** Why it is not, as a fact (a machine the person has to connect, `waitsForPerson`); absent: it is away, and no more is known */
  away?(): AcrossFact
  call(method: string, params: unknown): Promise<unknown>
  /** It said at this connection's offer that it reads mail kinds (`mailKinds`); otherwise what goes to it is downgraded (`forPeer`) */
  kinds?: boolean
}

/** A machine a hub links. `mail`: its answer to this connection's offer said it takes mail from this hub (#2067 item 2); undefined until it answered, while it is not `reachable` */
export type AcrossMachine = AcrossPeer & { id: string; mail?: boolean | undefined }

/** What this host reaches, given once its links exist (main.ts); absent parts are a role this host does not have */
export type AcrossPeers = {
  /** A hub, by its id, as it offered here; `you` is this machine's id there, null for a hub that offered no mail */
  hub?(id: string): (AcrossPeer & { you: string | null }) | undefined
  /** `label`: the prefix the hub's own sessions go under here (`LinkedHubs.peer`) */
  hubs?(): (AcrossPeer & { id: string; label: string; you: string | null; offered?: string | null })[]
  /** The hub that started a session here (`startingHub`), for `parent` */
  startingHub?(sessionId: string): { id: string; name: string } | null
  /** A machine this hub links, by its id */
  machine?(id: string): AcrossMachine | undefined
  /** The prefix this hub's own sessions go under on its machines (`ownHubLabel`) */
  label?(): string | null
  /** A linked machine's session as `<name> on <machine>`, from this hub's mirror of it */
  machineSession?(machineId: string, sessionId: string): string | undefined
  /** Its state as that mirror last had it (`waiting_input`, `idle`, …) */
  machineState?(machineId: string, sessionId: string): string | undefined
  /** The linked machines' sessions as this hub's mirror last had them, and the machines that are not reachable */
  machineDirectory?(): { entries: FoundEntry[]; away: { name: string; why: string }[] }
  /** The session here that started a machine's child, by the child's qualified id (`<machine>.<id>`), for that child's `parent` */
  parentOf?(qualifiedId: string): string | undefined
  /** This computer's name, as the other side reads it */
  selfName(): string
  /**
   * `fn` runs each time a hub offers mail here again: what became of mail that crossed is told then (§6). A hub hears its
   * machines answer its offer through `MachineDeps.onOfferAnswered`
   */
  onConnect?(fn: () => void): void
}

export type MailAcrossDeps = {
  hostId: string
  /** Mail from the other side is written here as the mailbox writes any: a send, or a reply to the mail it names */
  mailbox: Mailbox
  records: MailStore
  reach: Pick<MailReach, 'labelOf' | 'projectOf' | 'untrusted' | 'projectLabel' | 'mayWrite' | 'isAssistant' | 'gone' | 'shownId'>
  /** This host's own sessions as the directory lists them */
  ownEntries(): FoundEntry[]
  /** The session here an id from the other side names, whole or short as that side shows it; else the word (design §3 "보인 그대로") */
  sharedId?(word: string): string
  now?: () => number
  /**
   * When what became of crossing mail was last told to every linked side, kept in the store: rows settled since are told
   * again after a restart, so none that was never told is lost. Absent: every crossing row is read at each change
   */
  toldAt?: { get(): number | null; set(at: number): void }
  /** Runs `fn` soon; tests run it at once */
  soon?: (fn: () => void) => void
  log?: (line: string) => void
}

/** Where an address is, from this host: here, a machine this hub links, or a hub's side */
export type Route = { kind: 'here' } | { kind: 'machine'; machineId: string; sessionId: string } | { kind: 'hub'; hubId: string }

/** A send whose answer did not come back: it may have been written on the other side (`MailAcross.unsure`) */
export type Unsure = { sender: string; to: string; fields: Kept; computer: string; at: number }

/**
 * Whether two sends say the same: a send again of an unsure one goes under its id only then (`idFor`). The choices count, in their order: a pick
 * crosses as its number, which each side reads against its own copy's list
 */
const sameMessage = (a: Unsure['fields'], b: Unsure['fields']): boolean =>
  a.text === b.text &&
  a.replyTo === b.replyTo &&
  a.needsReply === b.needsReply &&
  (a.ends ?? true) === (b.ends ?? true) &&
  (a.urgent ?? false) === (b.urgent ?? false) &&
  JSON.stringify(a.choices ?? null) === JSON.stringify(b.choices ?? null) &&
  a.choice === b.choice

/** How long, and how many, unsure sends are kept: a copy is kept for one only while it is likely to be heard of */
const UNSURE_MS = DAY_MS
const UNSURE_MAX = 500

/**
 * What a send across keeps in its copy here: the fields that cross, its choices among them (a reply to the copy picks from them), and that its
 * sender marked it as a question (#2348, `MailFacts.question`), which only this side reads
 */
export type Kept = { text: string; needsReply: boolean; urgent?: boolean; replyTo?: string; ends?: boolean; choices?: string[]; question?: true; choice?: number }

/**
 * What goes to a peer of a send's fields (docs/plans/mail-kinds.md §5): all of them to one that reads mail kinds. To an older one an answer
 * goes as its reply, with `choice: 0` when it answers an ask with choices in words (it refuses a missing choice); an ask or a note said in
 * reply goes as a new mail headed `Re <id>:`, so it settles nothing there
 */
export type KindFields = { text: string; replyTo?: string | undefined; ends?: boolean | undefined; choice?: number | undefined }
export function forPeer(f: KindFields, kinds: boolean | undefined, hasChoices: (id: string) => boolean): { text: string; replyTo?: string; ends?: boolean; choice?: number } {
  const { text, replyTo, ends, choice } = f
  const picked = { text, ...(choice !== undefined ? { choice } : {}) }
  if (replyTo === undefined) return picked
  if (kinds) return { ...picked, replyTo, ...(ends !== undefined ? { ends } : {}) }
  if (ends === false) return { ...picked, text: `Re ${replyTo}: ${text}` }
  return { ...picked, replyTo, ...(choice === undefined && hasChoices(replyTo) ? { choice: 0 } : {}) }
}

/** The other side's answer to one call (`AcrossCore.ask`): written there, or refused; `maybe`: it may have been written there */
export type Answer = { ok: true; messageId: string; to: string; address: string; ended?: boolean } | { ok: false; why: string; said: AcrossFact; text?: string; maybe?: boolean }

/** A send to a side not connected now: not sent */
export const unreachable = (peer: AcrossPeer) => ({ ok: false as const, why: 'link_down', said: peer.away?.() ?? { fact: 'away' as const, computer: peer.name } })

/**
 * Whether `full` is the session `named` names, as the host that has it named it back (#2703): the same address, or the same host and
 * machine (`<machine>.`) with `named`'s id, short or whole, completed (`idCompletes`). Never another party (`person`), another
 * machine's session or another id: a peer's answer cannot point a copy elsewhere
 */
export function completes(named: string, full: string): boolean {
  if (named === full) return true
  const a = parseAddress(named)
  const b = parseAddress(full)
  if (a?.kind !== 'session' || b?.kind !== 'session' || a.host !== b.host) return false
  const [aOn, aId] = machineAndId(a.sessionId)
  const [bOn, bId] = machineAndId(b.sessionId)
  return aOn === bOn && idCompletes(aId, bId)
}

/** A session id as its machine's prefix (`m1.`, or none) and its own id */
function machineAndId(sessionId: string): [string, string] {
  const dot = sessionId.indexOf('.')
  return dot < 0 ? ['', sessionId] : [sessionId.slice(0, dot + 1), sessionId.slice(dot + 1)]
}

export class AcrossCore {
  protected peers: AcrossPeers | null = null
  /** The names of sessions on the other side, as last heard (from a message or a search) */
  protected readonly names = new Map<string, string>()
  /** The names of the computers on the other side, by host id, as last heard on a call of theirs: a refusal names one that is no longer linked by it */
  protected readonly computers = new Map<string, string>()
  /**
   * The sends from here not yet answered, or whose answer was lost (the link failed or the answer did not come in time),
   * by message id. The other side may have written one: a second send of the same words reuses its id, which the other
   * side takes as the one it has, and the copy is kept here once the other side's row or a reply to it arrives
   */
  protected readonly unsure = new Map<string, Unsure>()
  protected readonly now: () => number

  constructor(protected readonly d: MailAcrossDeps) {
    this.now = d.now ?? Date.now
  }

  /** This host's id in mail addresses: a hub that links it reads its mail in the hub's terms by it (`host.hubOffer`'s answer, #2268) */
  get hostId(): string {
    return this.d.hostId
  }

  // ── Addresses ──

  protected route(address: string): Route | null {
    const p = parseAddress(address)
    if (p?.kind !== 'session') return null
    if (p.host === this.d.hostId) {
      const dot = p.sessionId.indexOf('.')
      return dot < 0 ? { kind: 'here' } : { kind: 'machine', machineId: p.sessionId.slice(0, dot), sessionId: p.sessionId.slice(dot + 1) }
    }
    return { kind: 'hub', hubId: p.host }
  }

  /** The computers a session's `<computer>.<id>` names here (`ShownIds`), read at each call */
  refComputers(): RefComputers {
    return {
      machine: (id) => this.peers?.machine?.(id) !== undefined,
      label: () => this.peers?.label?.() ?? null,
      hubs: () => this.peers?.hubs?.() ?? [],
    }
  }

  /** Whether `hostId` is a hub that links this host, reachable now or not: one that offered here on this run, or one kept from an earlier run that took mail (`LinkedHubs.peer`) */
  isHub(hostId: string): boolean {
    return this.peers?.hub?.(hostId) !== undefined
  }

  /** Whether an address is a session on another host: this host never delivers to it, and never writes to it but a copy */
  foreign(address: string): boolean {
    const r = this.route(address)
    return r !== null && r.kind !== 'here'
  }

  /** A foreign session's name as last heard, with its computer: what this host's mail shows for it */
  foreignName(address: string): { name: string } | undefined {
    const r = this.route(address)
    if (!r || r.kind === 'here') return undefined
    const heard = this.names.get(address) ?? (r.kind === 'machine' ? this.peers?.machineSession?.(r.machineId, r.sessionId) : undefined)
    if (heard) return { name: heard }
    const computer = this.computerOf(r)
    return { name: computer ? `a session on ${computer}` : this.d.reach.shownId(address) }
  }

  /** A linked machine's session's state as this hub's mirror last had it, for the person's Inbox; undefined for any other address */
  foreignState(address: string): string | undefined {
    const r = this.route(address)
    return r?.kind === 'machine' ? this.peers?.machineState?.(r.machineId, r.sessionId) : undefined
  }

  protected computerOf(r: Route): string | null {
    if (r.kind === 'machine') return this.peers?.machine?.(r.machineId)?.name ?? null
    if (r.kind === 'hub') return this.peers?.hub?.(r.hubId)?.name ?? null
    return null
  }

  /** On a machine, its own session as the hub `hubId` names it */
  protected asHubNames(hubId: string, address: string): string {
    const you = this.peers?.hub?.(hubId)?.you
    return inHubTerms(address, hubId, you ? { host: this.d.hostId, id: you } : undefined)
  }

  /** On a machine, an address as the hub `hubId` names it, as this host names it (its own sessions are its own again) */
  protected fromHubNames(hubId: string, address: string): string {
    if (address === PERSON) return sessionAddress(hubId, PERSON_ID)
    const you = this.peers?.hub?.(hubId)?.you
    const p = parseAddress(address)
    if (!you || p?.kind !== 'session' || p.host !== hubId || !p.sessionId.startsWith(`${you}.`)) return address
    const own = p.sessionId.slice(you.length + 1)
    // Not an id at all (`<you>.`, `<you>..x`): left in the hub's names, so it names nothing here
    return isSessionId(own) ? this.d.mailbox.sessionAddress(own) : address
  }

  /**
   * The id a send to `to` goes under: the one of an unsure send of the same message by the same sender (its words, what it
   * answers, whether it is urgent and wants a reply, its choices or the one it picks), so the other side takes it as the message
   * it may have, else a new one, kept as unsure until the other side answers. A send again that changes any of them is another
   * message: under the same id the other side would keep the first, and its urgency, question or choices would be lost (#2067)
   */
  protected idFor(sender: string, to: string, fields: Kept, computer: string): string {
    const now = this.now()
    for (const [id, u] of this.unsure) {
      if (now - u.at > UNSURE_MS) this.unsure.delete(id)
      else if (u.sender === sender && u.to === to && sameMessage(u.fields, fields)) return id
    }
    const id = this.d.mailbox.mintId()
    this.unsure.set(id, { sender, to, fields, computer, at: now })
    for (const old of this.unsure.keys()) {
      if (this.unsure.size <= UNSURE_MAX) break
      this.unsure.delete(old)
    }
    return id
  }

  /** The other side's answer to the send of `id`: one it gave, written or refused, ends the doubt; a lost one keeps it */
  protected settle<R extends { ok: boolean; maybe?: boolean }>(id: string, r: R): R {
    if (r.ok || !r.maybe) this.unsure.delete(id)
    return r
  }

  /**
   * The copy of an unsure send, kept now that the other side showed it has the message (its row or a reply came). It stays
   * unsure: the sender, told the send failed, may send the same words again, which then go under this id and find it there
   */
  protected adopt(messageId: string, recipient: string): void {
    const u = this.unsure.get(messageId)
    // Kept under the address the other side names it by: the sender may have given its id short (#2703)
    if (!u || !completes(u.to, recipient) || this.d.records.messages.message(messageId)) return
    try {
      this.d.mailbox.sentAcross(u.sender, { id: messageId, to: recipient, ...u.fields })
    } catch (e) {
      this.d.log?.(`[mail] the copy of ${messageId}, which ${u.computer} took, could not be kept here: ${errorMessage(e)}`)
    }
  }

  /** One call to the other side, its failure as facts (`AcrossFact`), with the other side's own words (`text`) when it refused; `maybe`: it may have been written there */
  protected async ask(peer: AcrossPeer, method: string, params: unknown): Promise<Answer> {
    if (!peer.reachable) return unreachable(peer)
    let raw: unknown
    try {
      raw = await peer.call(method, params)
    } catch (err) {
      const said = withoutStop(oneLineText(errorMessage(err), 500))
      // It answered with an error of its own: it was there, and an error raised after it wrote cannot be told from one before
      return { ok: false, why: isPeerAnswer(err) ? 'refused' : 'link_down', maybe: true, said: { fact: 'unsure', computer: peer.name, error: said } }
    }
    const parsed = HubMailResult.safeParse(raw)
    if (!parsed.success) return { ok: false, why: 'link_down', maybe: true, said: { fact: 'unsure', computer: peer.name, error: null } }
    const r = parsed.data
    const why = (!r.ok && reasonWord(r.why)) || 'refused'
    if (!r.ok) return { ok: false, why, said: { fact: 'refused', computer: peer.name, why }, text: r.text }
    return { ok: true, messageId: oneLineText(r.messageId, 200), to: displayName(r.to, 120), address: r.address, ...(r.ended !== undefined ? { ended: r.ended } : {}) }
  }

  /** A session here as the other side's answer names it, to `reader` there in its terms; written whatever its label */
  protected label(to: string, reader?: string): string {
    if (to === PERSON) return 'the person'
    try {
      return displayName(this.d.reach.labelOf(to, reader), 120)
    } catch {
      return to
    }
  }

  protected selfName(): string {
    return this.peers?.selfName() ?? 'this computer'
  }
}

/** A session's mail to a child it started on a linked machine, and that child gone with its machine */
export type LinkedMail = {
  /** Its task: mail from the caller that needs the child's reply (design §5), sent across the link as every mail across is (`MailAcross.send`) */
  send(callerId: string, childId: string, text: string): Promise<AcrossSent>
  /** The child is gone for good with its machine (removed from Centralu): the replies it owed end, and their senders are told (W19) */
  gone(childId: string): void
}
