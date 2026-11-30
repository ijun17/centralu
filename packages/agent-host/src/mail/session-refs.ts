import { MACHINE_ID_RE, errorMessage, oneLineText } from '@cc/protocol'
import { PERSON, ROLE_WORDS, inHubTerms, isPerson, isSessionId, parseAddress, sessionAddress, type RoleWord } from './address.js'
import type { FoundEntry } from './find.js'
import { refuse } from './rules.js'

/** A session of this host, as a name or id finds it */
export type HereSession = { id: string; name: string; project: string | null; state: string }

/**
 * What a tool's session argument names: a role, an address (an app's or Centralu's as given, a session's as `<computer>.<id>` names it), or a word with
 * the sessions here it names (none, one, or several of one name)
 */
export type SessionRef = { role: RoleWord } | { address: string } | { word: string; here: HereSession[] }

/** The computers a `<computer>.<id>` can name, read at each call: a hub's machines, or the hubs that link a machine */
export type RefComputers = {
  machine(id: string): boolean
  /** The prefix this hub's own sessions go under on its machines; null on a host that is no hub */
  label(): string | null
  /** `you`: this machine's id there, under which that hub names this machine's sessions; `offered`: the label it offered, which its other machines know it by */
  hubs(): readonly { id: string; label: string; name: string; you: string | null; offered?: string | null }[]
  /** The sessions of this hub's machines named `name` exactly, from its mirror: no computer is asked */
  mirrored(name: string): FoundEntry[]
}

export type SessionRefsDeps = {
  hostId: string
  sessions(): HereSession[]
  assistantId(): string | null
  computers(): RefComputers
}

/**
 * How the host a text is read on names sessions, as far as this host knows it: `here` its own sessions' host, the hubs that link it (by label, and
 * its id there), whether another machine of such a hub goes without that hub's label, and `of`, an address of this host's as that host has it
 */
type View = { here: string | null; hubs: readonly { id: string; label: string; you: string | null }[]; bare(machine: string): boolean; of(address: string): string }

/** A seat's read rule (`CentraluTools.readsAs`), as the ids it lets the seat read */
export type Reads = (id: string) => boolean

const FORMS = 'Name a session by its id (<id> here, <computer>.<id> on another computer), its name, or "assistant", "parent" or "person".'

const NO_ROLE: Record<RoleWord, string> = {
  assistant: 'There is no Assistant yet.',
  parent: 'No session on this computer started this one.',
  person: 'The person is not a session.',
}

/** Whether `v` has a shape `SessionRefs.shown` prints for a session: its id, behind at most two computers (`<label>.<machine>.<id>`) */
export function isShownId(v: string, computers = 2): boolean {
  const dot = v.indexOf('.')
  const [computer, rest] = [v.slice(0, dot), v.slice(dot + 1)]
  return isSessionId(v) || (computers > 0 && dot > 0 && MACHINE_ID_RE.test(computer) && isShownId(rest, computers - 1))
}

/**
 * How every tool that takes a session reads it (mail's `to`, `sessions` read, send_to_session, agent_session): one set of forms, so what one tool
 * prints another takes (remote-hub.md §3.3). A session's address, whole or cut short, is refused with the id to write, never looked up as a name
 */
export class SessionRefs {
  constructor(private readonly d: SessionRefsDeps) {}

  /**
   * What `text` names for `callerId`. A session here by its id or name comes before any other reading, so a name with a dot
   * or a colon still finds its session. A word that names nothing here is left for mail to look up by name on other computers.
   * `reads`: the sessions a seat's view holds (`sessionId`); none out of it is found by name, nor by id unless `anyId`: mail writes to an
   * id the caller knows wherever it is (#2601), where the read tools read none out of view
   */
  ref(callerId: string, text: string, reads?: Reads, anyId = false): SessionRef {
    const t = text.trim()
    const role = ROLE_WORDS.find((r) => r === t.toLowerCase())
    if (role) return { role }
    const word = this.word(callerId, t, reads, anyId)
    // A linked machine's session whose name is shaped like an address is found by that name too, as one here is
    if (word.here.length > 0 || (/^(session|app):/i.test(t) && this.mirrored(t, reads).length > 0)) return word
    const p = parseAddress(t)
    if (p?.kind === 'session') throw refuse('bad_address', `${JSON.stringify(oneLineText(t, 80))} is a mail address, which tools do not take. For that session, write ${JSON.stringify(this.shown(t))}. ${FORMS}`)
    if (p) return { address: t }
    if (/^(session|app):/i.test(t)) {
      const rest = t.slice(Math.max(t.indexOf(':'), t.lastIndexOf('/')) + 1).trim()
      const meant = this.word(callerId, rest, reads, anyId).here.length === 1 ? ` For that session, write ${JSON.stringify(rest)}.` : ''
      throw refuse('bad_address', `${JSON.stringify(oneLineText(t, 80))} is not a session's address.${meant} ${FORMS}`)
    }
    return this.qualified(callerId, t, reads, anyId) ?? word
  }

  /**
   * The id `sessions` read, send_to_session and agent_session take for `text`: a role's session, a session here, or one of a machine this hub links
   * (`<machine>.<id>`). A word that names no session goes on as it is (an archived session's id, a start request's handle), for
   * the tool to judge. `reads`: the one read rule of a seat whose view is narrower than the host's (#2594); every lookup is made among
   * those sessions alone, so one out of view answers as a word that names nothing, with no id, state, computer or list of its own
   */
  sessionId(caller: { id: string; askedBy: string | null }, text: string, reads?: Reads): { ok: true; id: string } | { ok: false; error: string } {
    const t = text.trim()
    if (reads?.(t)) return { ok: true, id: t }
    try {
      const ref = this.ref(caller.id, t, reads)
      if ('role' in ref) {
        const id = ref.role === 'assistant' ? this.d.assistantId() : ref.role === 'parent' ? caller.askedBy : null
        // A role's session out of view is a word that names nothing, as its name is
        return id ? { ok: true, id: !reads || reads(id) ? id : t } : { ok: false, error: NO_ROLE[ref.role] }
      }
      // An address names this host's session by the id written, or one out of this tool's reach whatever the seat reads
      if ('address' in ref) return this.idOf(ref.address)
      // An id here is the one session; a name is looked for on this hub's machines too, as mail looks for it on every computer
      const exact = ref.here.length === 1 && ref.here[0]?.id === ref.word
      const found: { id?: string; address?: string; line: string }[] = [
        ...ref.here.map((s) => ({ id: s.id, line: `${s.id} (${s.state})` })),
        ...(exact ? [] : this.mirrored(ref.word, reads)).map((e) => ({ address: e.address, line: `${this.shown(e.address)} (${e.machine ?? 'another computer'}, ${e.state})` })),
      ]
      const [only] = found
      if (!only) return { ok: true, id: ref.word }
      if (found.length > 1) return { ok: false, error: `${found.length} sessions are named ${JSON.stringify(ref.word)}: ${found.slice(0, 8).map((f) => f.line).join(', ')}. Give the id of one.` }
      return only.id !== undefined ? { ok: true, id: only.id } : this.idOf(only.address ?? '')
    } catch (e) {
      return { ok: false, error: errorMessage(e) }
    }
  }

  /** This hub's machines' sessions named `name`, those whose id `reads` allows when given */
  private mirrored(name: string, reads?: Reads): FoundEntry[] {
    return this.d.computers().mirrored(name).filter((e) => !reads || this.within(e.address, reads))
  }

  /** Whether `reads` lets a seat read the session at `address`: this host's, or a machine's as this hub names it; never one it cannot name as an id */
  within(address: string, reads: Reads): boolean {
    const r = this.idOf(address)
    return r.ok && reads(r.id)
  }

  /** An address as these tools' id: this host's session, or a machine's as this hub names it; a hub's session is out of their reach */
  private idOf(address: string): { ok: true; id: string } | { ok: false; error: string } {
    const p = parseAddress(address)
    if (p?.kind === 'session' && p.host === this.d.hostId) return { ok: true, id: p.sessionId }
    const hub = p?.kind === 'session' ? this.d.computers().hubs().find((h) => h.id === p.host) : undefined
    const where = !hub ? 'not a session' : p?.kind === 'session' && p.sessionId.includes('.') ? `a session on a machine ${hub.name} links` : `a session on ${hub.name}`
    return { ok: false, error: `${JSON.stringify(oneLineText(this.shown(address), 120))} is ${where}, which this tool does not reach from this computer. Mail reaches a session on another computer.` }
  }

  /**
   * How a tool prints `address`, in the form `ref` reads back: a session here by its id, one on another computer as `<computer>.<id>`
   * (a hub by its label; another machine of a hub under that hub's label too while several hubs link this one, or one of this host's
   * machines has its id), the person as `person`. An app's address stays as it is. A hub this computer no longer links has no label left:
   * its id stands in, and reads back as no session. `reader`: a session on the other side of a link that reads the text, for which it is
   * printed as its host reads it back (`viewOf`)
   */
  shown(address: string, reader?: string): string {
    if (isPerson(address)) return PERSON
    const v = this.viewOf(reader)
    const p = parseAddress(v.of(address))
    if (p?.kind !== 'session') return address
    if (p.host === v.here) return p.sessionId
    const hub = v.hubs.find((h) => h.id === p.host)
    const dot = p.sessionId.indexOf('.')
    const machine = p.sessionId.slice(0, dot)
    if (dot > 0 && hub?.you === machine) return p.sessionId.slice(dot + 1)
    if (dot > 0 && hub && v.bare(machine)) return p.sessionId
    return `${hub?.label ?? p.host}.${p.sessionId}`
  }

  /**
   * How the host `reader` is on names sessions. A machine this hub links knows this hub by the label it offers, and its other machines under
   * that label, which reads back there whether one hub links it or several; a hub that links this machine names its own sessions and its
   * machines' by its ids, this host's as its machine, and another of its machines does as this one does, by the label offered. Any other
   * reader, or none, reads as this host does
   */
  private viewOf(reader: string | undefined): View {
    const c = this.d.computers()
    const hubs = c.hubs()
    const r = reader === undefined ? null : parseAddress(reader)
    if (r?.kind === 'session') {
      const dot = r.sessionId.indexOf('.')
      const machine = r.sessionId.slice(0, dot)
      const label = c.label()
      if (r.host === this.d.hostId && dot > 0 && label && c.machine(machine)) return { here: null, hubs: [{ id: r.host, label, you: machine }], bare: () => false, of: (a) => a }
      const hub = hubs.find((h) => h.id === r.host)
      const of = (a: string) => (hub ? inHubTerms(a, hub.id, hub.you ? { host: this.d.hostId, id: hub.you } : undefined) : a)
      if (hub && dot > 0 && machine !== hub.you && hub.offered) return { here: null, hubs: [{ id: hub.id, label: hub.offered, you: machine }], bare: () => false, of }
      if (hub) return { here: hub.id, hubs: [], bare: () => false, of }
    }
    return { here: this.d.hostId, hubs, bare: (m) => hubs.length === 1 && !c.machine(m), of: (a) => a }
  }

  /** The sessions here a word names: the one with that id, else those of that name but the caller (an heir has the name of the session it replaced) */
  private word(callerId: string, w: string, reads?: Reads, anyId = false): { word: string; here: HereSession[] } {
    const all = this.d.sessions()
    const exact = all.find((s) => s.id === w && (anyId || !reads || reads(s.id)))
    if (exact) return { word: w, here: [exact] }
    return { word: w, here: all.filter((s) => (!reads || reads(s.id)) && s.id !== callerId && s.name.trim().toLowerCase() === w.toLowerCase()) }
  }

  /**
   * `<computer>.<id>` as what it names: a machine this hub links, this machine's own session as a hub names it, a hub that links
   * this machine by its label (or its id, which older builds printed), another machine of the one hub there is, as that hub names
   * it, or else a machine of this host's, linked or not: mail across says which. null for a text of another shape
   */
  private qualified(callerId: string, t: string, reads?: Reads, anyId = false): SessionRef | null {
    const dot = t.indexOf('.')
    const computer = t.slice(0, dot)
    const id = t.slice(dot + 1)
    const c = this.d.computers()
    if (dot <= 0 || !MACHINE_ID_RE.test(computer) || !isSessionId(id)) return null
    if (c.machine(computer)) return { address: sessionAddress(this.d.hostId, t) }
    const hubs = c.hubs()
    if (hubs.some((h) => h.you === computer)) return this.word(callerId, id, reads, anyId)
    const named = hubs.filter((h) => h.label === computer || h.id === computer)
    if (named.length > 1) throw refuse('ambiguous', `${named.length} computers that link this one go by ${computer}: ${named.map((h) => JSON.stringify(h.name)).join(' and ')}. Write to the session by its name.`)
    const [hub] = named
    if (hub) return { address: sessionAddress(hub.id, id) }
    const [only] = hubs
    return { address: sessionAddress(only && hubs.length === 1 ? only.id : this.d.hostId, t) }
  }
}
