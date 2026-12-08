import type { AcrossFact } from '../kernel/across-fact.js'
import { rpcError } from '../kernel/rpc-error.js'
import { findMachine, qualifiedMachine, splitQualified } from './machine-ids.js'
import { awayFact, settleForCall } from './machine-reach.js'
import type { RoutedMachine, RpcHandler } from './router.js'

export { LOOKUP_MS, awayFact } from './machine-reach.js'
export { findMachine, qualifiedMachine, qualify, splitQualified } from './machine-ids.js'

/** What a module on top asks a machine in the machine's own terms: reads only, so every act goes through `LinkPort.call` */
export type MachineRead = 'host.sessions' | 'host.readSession' | 'host.recall' | 'projects.list' | 'host.hubAuto'

/** One linked machine as a module on top reads it: its name, its link, what it last listed, and its reads */
export type MirroredMachine = Pick<RoutedMachine, 'id' | 'name' | 'q' | 'reachable' | 'whyDown' | 'waitsForPerson' | 'lastKnown' | 'hides'> & {
  readonly attemptUnderWay: boolean
  /** How long a guess at a down machine stands (`RoutedMachine.callWindowMs`); 0 for none */
  readonly callWindowMs: number
  unshown(sessionId: string): unknown
  allUnshown(): unknown[]
  /** A read on the machine, in its terms */
  ask(method: MachineRead, params: unknown): Promise<unknown>
}

/**
 * The links as the modules on top reach them (docs/architecture.md §2): an act on a machine through the router, the machines
 * as last mirrored, and the machine an id names, tried first if it is down. Nothing else of the links' base layer
 * (dependency-cruiser); hub-auto.ts, which sessions/remote reads, is the machines module's
 */
export type LinkPort = {
  /** An act on a machine, in the hub's terms: the router's call, rewritten both ways as the hub's window's is */
  call(method: string, params: Record<string, unknown>): Promise<unknown>
  mirror(): readonly MirroredMachine[]
  /** The machine a machine id or a qualified id names, tried first if it is down (`settleForCall`): null when none does */
  reach(id: string): Promise<{ machine: MirroredMachine } | { away: AcrossFact } | null>
}

/** The machine an id names, without trying it: a qualified id by its prefix, else a machine's own id */
const machineNamed = (machines: Iterable<RoutedMachine>, id: string): RoutedMachine | null =>
  splitQualified(id) ? (qualifiedMachine(machines, id)?.machine ?? null) : findMachine(machines, id)

/** Without a router (the reading tests), nothing that acts is reachable */
const notRouted: RpcHandler = async (method) => {
  throw rpcError(`${method} cannot reach a linked machine here`)
}

/** The port over the linked machines and the hub's router (main.ts) */
export function linkPort(machines: () => Iterable<RoutedMachine>, route: RpcHandler = notRouted): LinkPort {
  /** Read when used: a machine's link and lists change under a kept one */
  const mirrored = (m: RoutedMachine): MirroredMachine => ({
    id: m.id,
    q: m.q,
    get name() {
      return m.name
    },
    get reachable() {
      return m.reachable
    },
    get whyDown() {
      return m.whyDown
    },
    get waitsForPerson() {
      return m.waitsForPerson
    },
    get attemptUnderWay() {
      return m.attemptUnderWay ?? false
    },
    get callWindowMs() {
      return m.callWindowMs ?? 0
    },
    lastKnown: (kind) => m.lastKnown(kind),
    hides: (session) => m.hides(session),
    unshown: (sessionId) => m.unshown?.(sessionId),
    allUnshown: () => m.allUnshown?.() ?? [],
    ask: (method, params) => m.call(method, params),
  })
  return {
    call: (method, params) => route(method, params),
    mirror: () => [...machines()].map(mirrored),
    reach: async (id) => {
      const m = machineNamed(machines(), id)
      if (!m) return null
      await settleForCall(m)
      return m.reachable ? { machine: mirrored(m) } : { away: awayFact(m) }
    },
  }
}
