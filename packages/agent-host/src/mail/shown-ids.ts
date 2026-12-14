import { MACHINE_ID_RE } from '@cc/protocol'
import { PERSON, inHubTerms, isPerson, isSessionId, parseAddress } from '../kernel/address.js'
import { idCompletes } from '../kernel/session-ref.js'

export type RefComputers = {
  machine(id: string): boolean
  label(): string | null
  hubs(): readonly { id: string; label: string; name: string; you: string | null; offered?: string | null }[]
}

type View = { here: string | null; hubs: readonly { id: string; label: string; you: string | null }[]; of(address: string): string }

export function isShownId(v: string, computers = 2): boolean {
  const dot = v.indexOf('.')
  const [computer, rest] = [v.slice(0, dot), v.slice(dot + 1)]
  return isSessionId(v) || (computers > 0 && dot > 0 && MACHINE_ID_RE.test(computer) && isShownId(rest, computers - 1))
}

export class ShownIds {
  constructor(private readonly d: { hostId: string; computers(): RefComputers }) {}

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

export function completes(named: string, full: string): boolean {
  if (named === full) return true
  const a = parseAddress(named)
  const b = parseAddress(full)
  if (a?.kind !== 'session' || b?.kind !== 'session' || a.host !== b.host) return false
  const [aOn, aId] = machineAndId(a.sessionId)
  const [bOn, bId] = machineAndId(b.sessionId)
  return (aOn === bOn || (aOn === '' && MACHINE_ID_RE.test(bOn.slice(0, -1)))) && idCompletes(aId, bId)
}

function machineAndId(sessionId: string): [string, string] {
  const dot = sessionId.indexOf('.')
  return dot < 0 ? ['', sessionId] : [sessionId.slice(0, dot + 1), sessionId.slice(dot + 1)]
}
