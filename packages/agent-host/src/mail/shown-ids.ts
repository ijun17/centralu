import { MACHINE_ID_RE } from '@cc/protocol'
import { PERSON, inHubTerms, isPerson, isSessionId, parseAddress } from '../kernel/address.js'
import { idCompletes } from '../kernel/session-ref.js'

// How a session's id is printed for a reader here or across a link (remote-hub.md §3.3); resolving a word is session-ref.ts's

/** The computers a `<computer>.<id>` can name, read at each call: a hub's machines, or the hubs that link a machine */
export type RefComputers = {
  machine(id: string): boolean
  /** The prefix this hub's own sessions go under on its machines; null on a host that is no hub */
  label(): string | null
  /** `you`: this machine's id there, under which that hub names this machine's sessions; `offered`: the label it offered, which its other machines know it by */
  hubs(): readonly { id: string; label: string; name: string; you: string | null; offered?: string | null }[]
}

/**
 * How the host a text is read on names sessions, as far as this host knows it: `here` its own sessions' host, the hubs that link it (by label, and
 * its id there), and `of`, an address of this host's as that host has it
 */
type View = { here: string | null; hubs: readonly { id: string; label: string; you: string | null }[]; of(address: string): string }

/** Whether `v` has a shape `ShownIds.shown` prints for a session: its id, behind at most two computers (`<label>.<machine>.<id>`) */
export function isShownId(v: string, computers = 2): boolean {
  const dot = v.indexOf('.')
  const [computer, rest] = [v.slice(0, dot), v.slice(dot + 1)]
  return isSessionId(v) || (computers > 0 && dot > 0 && MACHINE_ID_RE.test(computer) && isShownId(rest, computers - 1))
}

export class ShownIds {
  constructor(private readonly d: { hostId: string; computers(): RefComputers }) {}

  /**
   * How a tool prints `address`, in the form `ref` reads back: a session here by its id, one on another computer as `<computer>.<id>`
   * (a hub by its label; another machine of a hub always under that hub's label, `<label>.<machine>.<id>`, the one form
   * `MailAcross.shownAddress` reads, #2727), the person as `person`. An app's address stays as it is. A hub this computer no longer links has no label left:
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
      if (r.host === this.d.hostId && dot > 0 && label && c.machine(machine)) return { here: null, hubs: [{ id: r.host, label, you: machine }], of: (a) => a }
      const hub = hubs.find((h) => h.id === r.host)
      const of = (a: string) => (hub ? inHubTerms(a, hub.id, hub.you ? { host: this.d.hostId, id: hub.you } : undefined) : a)
      if (hub && dot > 0 && machine !== hub.you && hub.offered) return { here: null, hubs: [{ id: hub.id, label: hub.offered, you: machine }], of }
      if (hub) return { here: hub.id, hubs: [], of }
    }
    return { here: this.d.hostId, hubs, of: (a) => a }
  }
}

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
