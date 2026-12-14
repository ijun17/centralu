import { HubMailResult, displayName, errorMessage, oneLineText } from '@cc/protocol'
import type { MailStore } from '../dev-services/store/mailbox.js'
import type { Ending } from './port.js'
import { isPeerAnswer, reasonWord } from '../kernel/rpc-error.js'
import { withoutStop } from '../kernel/tool-answers.js'
import { PERSON, PERSON_ID, inHubTerms, isSessionId, parseAddress, sessionAddress } from '../kernel/address.js'
import type { FoundEntry } from './find.js'
import type { MailReach } from './reach.js'
import type { Mailbox } from './mailbox.js'
import { completes, type RefComputers } from './shown-ids.js'
import type { AcrossFact } from '../kernel/across-fact.js'
import { DAY_MS } from '../kernel/time-constants.js'
import { idCompletes, shortId } from '../kernel/session-ref.js'

export type AcrossSent = ({ ok: true; messageId: string; to: string; address: string; computer: string } & Ending) | { ok: false; why: string; said: AcrossFact }

export type AcrossPeer = {
  name: string
  reachable: boolean
  away?(): AcrossFact
  call(method: string, params: unknown): Promise<unknown>
  kinds?: boolean
}

export type AcrossMachine = AcrossPeer & { id: string; mail?: boolean | undefined }

export type AcrossPeers = {
  hub?(id: string): (AcrossPeer & { you: string | null }) | undefined
  hubs?(): (AcrossPeer & { id: string; label: string; you: string | null; offered?: string | null })[]
  startingHub?(sessionId: string): { id: string; name: string } | null
  machine?(id: string): AcrossMachine | undefined
  label?(): string | null
  machineSession?(machineId: string, sessionId: string): string | undefined
  machineState?(machineId: string, sessionId: string): string | undefined
  machineDirectory?(): { entries: FoundEntry[]; away: { name: string; why: string }[] }
  machineSessionIds?(): string[]
  parentOf?(qualifiedId: string): string | undefined
  selfName(): string
  onConnect?(fn: () => void): void
}

export type MailAcrossDeps = {
  hostId: string
  mailbox: Mailbox
  records: MailStore
  reach: Pick<MailReach, 'labelOf' | 'projectOf' | 'untrusted' | 'projectLabel' | 'mayWrite' | 'isAssistant' | 'gone' | 'shownId'>
  ownEntries(): FoundEntry[]
  sharedId?(word: string): string | null
  now?: () => number
  toldAt?: { get(): number | null; set(at: number): void }
  soon?: (fn: () => void) => void
  log?: (line: string) => void
}

export type Route = { kind: 'here' } | { kind: 'machine'; machineId: string; sessionId: string } | { kind: 'hub'; hubId: string }

export type Unsure = { sender: string; to: string; fields: Kept; computer: string; at: number }

const sameMessage = (a: Unsure['fields'], b: Unsure['fields']): boolean =>
  a.text === b.text &&
  a.replyTo === b.replyTo &&
  a.needsReply === b.needsReply &&
  (a.ends !== false) === (b.ends !== false) &&
  (a.urgent ?? false) === (b.urgent ?? false) &&
  JSON.stringify(a.choices ?? null) === JSON.stringify(b.choices ?? null) &&
  a.choice === b.choice

const UNSURE_MS = DAY_MS
const UNSURE_MAX = 500

export type Kept = { text: string; needsReply: boolean; urgent?: boolean; replyTo?: string; ends?: boolean; choices?: string[]; question?: true; choice?: number }

export type Answer = { ok: true; messageId: string; to: string; address: string; ended?: boolean } | { ok: false; why: string; said: AcrossFact; text?: string; maybe?: boolean }

export const unreachable = (peer: AcrossPeer) => ({ ok: false as const, why: 'link_down', said: peer.away?.() ?? { fact: 'away' as const, computer: peer.name } })

export class AcrossCore {
  protected peers: AcrossPeers | null = null
  protected readonly names = new Map<string, string>()
  protected readonly computers = new Map<string, string>()
  protected readonly unsure = new Map<string, Unsure>()
  protected readonly now: () => number

  constructor(protected readonly d: MailAcrossDeps) {
    this.now = d.now ?? Date.now
  }

  get hostId(): string {
    return this.d.hostId
  }

  protected route(address: string): Route | null {
    const p = parseAddress(address)
    if (p?.kind !== 'session') return null
    if (p.host === this.d.hostId) {
      const dot = p.sessionId.indexOf('.')
      return dot < 0 ? { kind: 'here' } : { kind: 'machine', machineId: p.sessionId.slice(0, dot), sessionId: p.sessionId.slice(dot + 1) }
    }
    return { kind: 'hub', hubId: p.host }
  }

  refComputers(): RefComputers {
    return {
      machine: (id) => this.peers?.machine?.(id) !== undefined,
      label: () => this.peers?.label?.() ?? null,
      hubs: () => this.peers?.hubs?.() ?? [],
    }
  }

  isHub(hostId: string): boolean {
    return this.peers?.hub?.(hostId) !== undefined
  }

  foreign(address: string): boolean {
    const r = this.route(address)
    return r !== null && r.kind !== 'here'
  }

  protected shownParty(to: string, reader: string): string {
    return `${JSON.stringify(this.label(to, reader))} (${shortId(this.d.reach.shownId(to, reader))})`
  }

  protected onlyHub(): { id: string } | null {
    const hubs = this.peers?.hubs?.() ?? []
    const [only] = hubs
    return only && hubs.length === 1 ? only : null
  }

  protected onOtherMachine(asking: string, id: string): string | null {
    const hits = (this.peers?.machineSessionIds?.() ?? []).filter((q) => !q.startsWith(`${asking}.`) && idCompletes(id, q.slice(q.indexOf('.') + 1)))
    const [only] = hits
    return only && hits.length === 1 ? this.d.mailbox.sessionAddress(only) : null
  }

  protected noSession(id: string): HubMailResult {
    return { ok: false, why: 'unknown_session', text: `No session on ${this.selfName()} has the id ${JSON.stringify(oneLineText(id, 80))}.` }
  }

  away(address: string): boolean {
    const r = this.route(address)
    if (r?.kind === 'machine') return this.peers?.machine?.(r.machineId)?.reachable === false
    if (r?.kind === 'hub') return this.peers?.hub?.(r.hubId)?.reachable === false
    return false
  }

  foreignName(address: string): { name: string } | undefined {
    const r = this.route(address)
    if (!r || r.kind === 'here') return undefined
    const heard = this.names.get(address) ?? (r.kind === 'machine' ? this.peers?.machineSession?.(r.machineId, r.sessionId) : undefined)
    if (heard) return { name: heard }
    const computer = this.computerOf(r)
    return { name: computer ? `a session on ${computer}` : this.d.reach.shownId(address) }
  }

  foreignState(address: string): string | undefined {
    const r = this.route(address)
    return r?.kind === 'machine' ? this.peers?.machineState?.(r.machineId, r.sessionId) : undefined
  }

  protected computerOf(r: Route): string | null {
    if (r.kind === 'machine') return this.peers?.machine?.(r.machineId)?.name ?? null
    if (r.kind === 'hub') return this.peers?.hub?.(r.hubId)?.name ?? null
    return null
  }

  protected asHubNames(hubId: string, address: string): string {
    const you = this.peers?.hub?.(hubId)?.you
    return inHubTerms(address, hubId, you ? { host: this.d.hostId, id: you } : undefined)
  }

  protected fromHubNames(hubId: string, address: string): string {
    if (address === PERSON) return sessionAddress(hubId, PERSON_ID)
    const you = this.peers?.hub?.(hubId)?.you
    const p = parseAddress(address)
    if (!you || p?.kind !== 'session' || p.host !== hubId || !p.sessionId.startsWith(`${you}.`)) return address
    const own = p.sessionId.slice(you.length + 1)
    return isSessionId(own) ? this.d.mailbox.sessionAddress(own) : address
  }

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

  protected settle<R extends { ok: boolean; maybe?: boolean }>(id: string, r: R): R {
    if (r.ok || !r.maybe) this.unsure.delete(id)
    return r
  }

  protected adopt(messageId: string, recipient: string): void {
    const u = this.unsure.get(messageId)
    if (!u || !completes(u.to, recipient) || this.d.records.messages.message(messageId)) return
    try {
      this.d.mailbox.sentAcross(u.sender, { id: messageId, to: recipient, ...u.fields })
    } catch (e) {
      this.d.log?.(`[mail] the copy of ${messageId}, which ${u.computer} took, could not be kept here: ${errorMessage(e)}`)
    }
  }

  protected async ask(peer: AcrossPeer, method: string, params: unknown): Promise<Answer> {
    if (!peer.reachable) return unreachable(peer)
    let raw: unknown
    try {
      raw = await peer.call(method, params)
    } catch (err) {
      const said = withoutStop(oneLineText(errorMessage(err), 500))
      return { ok: false, why: isPeerAnswer(err) ? 'refused' : 'link_down', maybe: true, said: { fact: 'unsure', computer: peer.name, error: said } }
    }
    const parsed = HubMailResult.safeParse(raw)
    if (!parsed.success) return { ok: false, why: 'link_down', maybe: true, said: { fact: 'unsure', computer: peer.name, error: null } }
    const r = parsed.data
    const why = (!r.ok && reasonWord(r.why)) || 'refused'
    if (!r.ok) return { ok: false, why, said: { fact: 'refused', computer: peer.name, why }, text: r.text }
    return { ...r, messageId: oneLineText(r.messageId, 200), to: displayName(r.to, 120) }
  }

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

export type LinkedMail = {
  send(callerId: string, childId: string, text: string): Promise<AcrossSent>
  gone(childId: string): void
}
