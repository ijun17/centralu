import type { AcrossFact } from '../kernel/across-fact.js'
import { rpcError } from '../kernel/rpc-error.js'
import { findMachine, qualifiedMachine, splitQualified } from './machine-ids.js'
import { awayFact, settleForCall } from './machine-reach.js'
import type { RoutedMachine, RpcHandler } from './router.js'

export { LOOKUP_MS, awayFact } from './machine-reach.js'
export { findMachine, qualifiedMachine, qualify, splitQualified } from './machine-ids.js'

export type MachineRead = 'host.sessions' | 'host.readSession' | 'host.recall' | 'projects.list' | 'host.hubAuto'

export type MirroredMachine = Pick<RoutedMachine, 'id' | 'name' | 'q' | 'reachable' | 'whyDown' | 'waitsForPerson' | 'lastKnown' | 'hides'> & {
  readonly attemptUnderWay: boolean
  readonly callWindowMs: number
  unshown(sessionId: string): unknown
  allUnshown(): unknown[]
  ask(method: MachineRead, params: unknown): Promise<unknown>
}

export type LinkPort = {
  call(method: string, params: Record<string, unknown>): Promise<unknown>
  mirror(): readonly MirroredMachine[]
  reach(id: string): Promise<{ machine: MirroredMachine } | { away: AcrossFact } | null>
}

const machineNamed = (machines: Iterable<RoutedMachine>, id: string): RoutedMachine | null =>
  splitQualified(id) ? (qualifiedMachine(machines, id)?.machine ?? null) : findMachine(machines, id)

const notRouted: RpcHandler = async (method) => {
  throw rpcError(`${method} cannot reach a linked machine here`)
}

export function linkPort(machines: () => Iterable<RoutedMachine>, route: RpcHandler = notRouted): LinkPort {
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
