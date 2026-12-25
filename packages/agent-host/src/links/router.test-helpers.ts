import { hiddenKind } from './session-mirror.js'
import { Qualifier } from './qualifier.js'
import { Router, type RoutedMachine } from './router.js'
import { ROUTES } from '../rpc.js'

export class FakeMachine implements RoutedMachine {
  readonly q: Qualifier
  reachable = true
  waitsForPerson = false
  calls: { method: string; params: unknown }[] = []
  timeouts: Record<string, number | undefined> = {}
  answers: Record<string, unknown> = {}
  mirror: Record<'sessions' | 'projects', unknown[] | null> = { sessions: null, projects: null }
  constructor(
    readonly id: string,
    slot: number,
    readonly name = `Machine ${id}`,
  ) {
    this.q = new Qualifier(id, slot)
  }
  async call(method: string, params: unknown, timeoutMs?: number) {
    this.calls.push({ method, params })
    this.timeouts[method] = timeoutMs
    const a = this.answers[method]
    if (a instanceof Error) throw a
    return typeof a === 'function' ? (a as (p: unknown) => unknown)(params) : (a ?? { ok: true })
  }
  lastKnown(kind: 'sessions' | 'projects') {
    return this.mirror[kind]
  }
  async askList(kind: 'sessions' | 'projects', ask: () => Promise<unknown>) {
    const list = await ask()
    if (Array.isArray(list)) this.mirror[kind] = list
    return list
  }
  hides(s: unknown) {
    return hiddenKind(s)
  }
}

export function rig() {
  const local: { method: string; params: unknown }[] = []
  const localAnswers: Record<string, unknown> = {}
  const m1 = new FakeMachine('m1', 1)
  const m2 = new FakeMachine('m2', 2)
  const reportsChanged: number[] = []
  const router = new Router({ routes: ROUTES,
    local: async (method, params) => {
      local.push({ method, params })
      return localAnswers[method] ?? { ok: true, from: 'hub' }
    },
    machines: () => [m1, m2],
    reportsChanged: () => reportsChanged.push(reportsChanged.length + 1),
  })
  return { router, local, localAnswers, m1, m2, reportsChanged }
}
