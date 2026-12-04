import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionInfo } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { ChildOwnership } from './child-ownership.js'
import { AskProjectFlow, type AskProjectHost } from './ask-project-flow.js'

/*
 * The delegation flow over a host it reaches only through `AskProjectHost` (#428). The host here is a proxy that fails
 * on any member a test did not give it, so each test also says what of the manager its path reads. The tools' own
 * behaviour is covered over the real manager (ask-project, start-agent, agent-start-requests, handoff-children, ...).
 */

let store: Store
let meta: Map<string, SessionInfo>
let children: ChildOwnership

const session = (id: string, extra: Partial<SessionInfo> = {}): SessionInfo =>
  ({ id, name: id, kind: 'worker', projectId: 'p1', tool: 'claude', state: 'idle', permissionPreset: 'normal', ...extra }) as SessionInfo

/** A host with only `given`; reading anything else throws, naming it */
function hostWith(given: Partial<AskProjectHost>): AskProjectHost {
  return new Proxy(given as AskProjectHost, {
    get(target, key) {
      if (key in target) return target[key as keyof AskProjectHost]
      throw new Error(`the ask flow read host.${String(key)}, which this test did not give it`)
    },
  })
}

beforeEach(() => {
  store = new Store()
  meta = new Map([['caller', session('caller')], ['heir', session('heir', { name: 'Heir' })], ['child', session('child', { name: 'Child' })]])
  children = new ChildOwnership(store)
})
afterEach(() => store.close())

describe('the gates read before anything is asked', () => {
  it('a session with no project cannot ask another project', async () => {
    meta.set('loose', session('loose', { projectId: null }))
    const flow = new AskProjectFlow(hostWith({ meta }))
    expect(await flow.askProject('loose', { project: 'p2', task: 'x' })).toEqual({ ok: false, error: 'This session belongs to no project, so it cannot ask another one' })
  })

  it('an ask is mail to a session there, not a start: a session at the deepest level asks, behind its project\'s trust (#2633)', () => {
    meta.set('asked', session('asked', { askedBy: 'caller', permissionPreset: 'auto', level: 2 }))
    const opened: string[] = []
    const flow = new AskProjectFlow(hostWith({
      meta, children, store,
      uiPreferences: () => ({ agentDepth: 1 }) as never,
      trustGate: (id, _projectId, boundary) => (opened.push(`${id}:${boundary}`), null),
    }))
    expect(flow.askGateError('asked')).toBeNull()
    expect(opened).toEqual(['asked:asking another project'])
  })

})
