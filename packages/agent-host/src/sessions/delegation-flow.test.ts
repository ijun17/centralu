import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type SessionInfo } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { ChildOwnership, type Delegation } from './child-ownership.js'
import { DelegationFlow, type DelegationHost } from './delegation-flow.js'
import { ASSISTANT_PLACE } from './start-agent-terms.js'

/*
 * The delegation flow over a host it reaches only through `DelegationHost` (#428). The host here is a proxy that fails
 * on any member a test did not give it, so each test also says what of the manager its path reads. The tools' own
 * behaviour is covered over the real manager (ask-project, start-agent, agent-start-requests, handoff-children, ...).
 */

let store: Store
let meta: Map<string, SessionInfo>
let children: ChildOwnership

const session = (id: string, extra: Partial<SessionInfo> = {}): SessionInfo =>
  ({ id, name: id, kind: 'worker', projectId: 'p1', tool: 'claude', state: 'idle', permissionPreset: 'normal', pendingApproval: null, pendingQuestions: [], ...extra }) as SessionInfo

/** A host with only `given`; reading anything else throws, naming it */
function hostWith(given: Partial<DelegationHost>): DelegationHost {
  return new Proxy(given as DelegationHost, {
    get(target, key) {
      if (key in target) return target[key as keyof DelegationHost]
      throw new Error(`the flow read host.${String(key)}, which this test did not give it`)
    },
  })
}

beforeEach(() => {
  store = new Store()
  meta = new Map([['caller', session('caller')], ['heir', session('heir', { name: 'Heir' })], ['child', session('child', { name: 'Child' })]])
  children = new ChildOwnership(store)
})
afterEach(() => store.close())

describe('the place a start holds', () => {
  it("a project's running children and its reserved starts count against the ceiling together", () => {
    // The store too: children on linked machines count under the ceiling (#1038), and none are recorded here
    const flow = new DelegationFlow(hostWith({ meta, children, store, uiPreferences: () => ({ agentCeiling: 2 }) as never, roleOf: () => 'session' }))
    const ceiling = flow.starts.agentCeilingError.bind(flow.starts)
    const reserve = flow.starts.reservePlace.bind(flow.starts)
    expect(ceiling('caller', 'p1')).toBeNull()
    children.setDelegation('caller>child', { callerId: 'caller', sessionId: 'child', agent: true, settled: false } as unknown as Delegation)
    const place = reserve('caller', 'p1')
    if (!('release' in place)) throw new Error('no place')
    const full =
      '2 agents started by this project\'s sessions are already working, the most at once. Wait for one\'s report, or stop one with sessions(action="stop", args={sessionId: "…"}), then try again.'
    expect(ceiling('caller', 'p1')).toBe(full)
    expect(reserve('caller', 'p1')).toEqual({ error: full })
    place.release()
    place.release()
    expect(ceiling('caller', 'p1')).toBeNull()
  })

  // #853: the Assistant's children outside any project count in a place of their own, said as its own
  it("counts the Assistant's children as the ones it started", () => {
    meta.set('orch', session('orch', { kind: 'orchestrator', projectId: null }))
    meta.set('kid', session('kid', { projectId: null }))
    children.setDelegation('orch>kid', { callerId: 'orch', sessionId: 'kid', agent: true, settled: false } as unknown as Delegation)
    const flow = new DelegationFlow(hostWith({ meta, children, store, uiPreferences: () => ({ agentCeiling: 1 }) as never, roleOf: () => 'assistant' }))
    expect(flow.starts.agentCeilingError('orch', ASSISTANT_PLACE)).toBe(
      '1 agents you started are already working, the most at once. Wait for one\'s report, or stop one with sessions(action="stop", args={sessionId: "…"}), then try again.',
    )
  })

  it('releasing a place twice gives back one place, not two', () => {
    const flow = new DelegationFlow(hostWith({ meta, children, store, uiPreferences: () => ({ agentCeiling: 3 }) as never, roleOf: () => 'session' }))
    const reserve = flow.starts.reservePlace.bind(flow.starts)
    children.setDelegation('caller>child', { callerId: 'caller', sessionId: 'child', agent: true, settled: false } as unknown as Delegation)
    const a = reserve('caller', 'p1')
    expect(reserve('caller', 'p1')).toHaveProperty('release')
    if (!('release' in a)) throw new Error('no place')
    a.release()
    a.release()
    expect(reserve('caller', 'p1')).toHaveProperty('release')
    expect(reserve('caller', 'p1')).toHaveProperty('error')
  })
})

// #1948: start_agent, ask_project and a fork each gave work by a copy of their own; one way now, at its owner
describe('work is given one way', () => {
  it('no source but the flow itself registers a delegated turn: every giver goes through delegate', () => {
    const src = fileURLToPath(new URL('..', import.meta.url))
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !/\.test(-helpers)?\.ts$/.test(f))
    const callers = files.filter((f) => readFileSync(join(src, f), 'utf8').includes('.startDelegation('))
    expect(callers.map((f) => f.replaceAll('\\', '/'))).toEqual(['sessions/delegation-flow.ts'])
  })
})
