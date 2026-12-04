import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sessionLiveDefaults, type BackgroundTask, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import type { RoutedCard, SessionHandle } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import type { AgentRunWait } from './app-agents.js'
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

/** The answers a handoff leaves, private to the flow */
type HandedOver = {
  handedOverAnswer(callerId: string, id: string): { ok: false; error: string } | undefined
  handedOverReply(callerId: string, id: string): { ok: false; error: string }
}
const handed = (flow: DelegationFlow) => flow as unknown as HandedOver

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

/*
 * The waits on a delegation's turn, and agent_session's send and stop, over the real ownership: what a regression there
 * loses is the child's answer, or the call answers the task when it should not (docs/plans/mailbox.md §10.6.3), or it leaves a wait,
 * a turn link or a delegation behind that misroutes the next one. The child's turn is driven as the manager drives it, through the
 * wait in `agentRuns`.
 */
describe("a child's turn and the call waiting on it", () => {
  /** The host is quitting (`disposeAll`) */
  let quitting = false
  let running: BackgroundTask[] = []
  let cards: RoutedCard[] = []
  let raiseCard: () => void = () => {}
  let interrupted: string[] = []
  let agentRuns: Map<string, AgentRunWait>
  let root: string

  beforeEach(() => {
    quitting = false
    running = []
    cards = []
    interrupted = []
    agentRuns = new Map()
    root = tempRoot('cc-delegation-')
    store.projects.addProject({ id: 'p1', path: root, name: 'P1', trusted: true })
    meta.set('child', session('child', { name: 'Child', askedBy: 'caller' }))
    // The child's row, which its conversation is stored under
    store.sessions.upsertSession({
      ...sessionLiveDefaults(),
      id: 'child', projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: 'Child', autoNamed: false, state: 'idle',
      lastReadSeq: 0, lastSeq: 0, createdAt: 1, waitingSince: null, live: true, model: null, effort: null, verbosity: null, serviceTier: null,
      permissionPreset: 'normal', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
    } as SessionInfo)
  })
  afterEach(() => removeTree(root))

  /** The manager's part these paths read, and `extra` on top; anything else throws, naming it */
  function flowWith(extra: Partial<DelegationHost> = {}): DelegationFlow {
    const given: Partial<DelegationHost> = {
      meta,
      children,
      store,
      agentRuns,
      handles: new Map([['child', { interrupt: () => void interrupted.push('child') } as unknown as SessionHandle]]),
      get closing() {
        return quitting
      },
      autoBoundaryOpen: () => false,
      routedCards: () => cards,
      untilCard: () => ({ asked: new Promise<'asked'>((resolve) => (raiseCard = () => resolve('asked'))), done: () => {} }),
      ownTasksRunning: () => running,
      roleOf: () => 'session',
      withdrawMail: () => 0,
      // No compaction with a next step: a turn's end is the work's (#2164)
      selfCompaction: { goesOn: () => false },
    }
    Object.defineProperties(given, Object.getOwnPropertyDescriptors(extra))
    return new DelegationFlow(hostWith(given))
  }
  const target = () => ({ id: 'p1', name: 'P1', path: root })
  const event = (e: Record<string, unknown>) => agentRuns.get('child')!.onEvent({ sessionId: 'child', ...e } as NormalizedEvent)
  /** The child's turn writes its answer and ends */
  const finishes = (text: string) => {
    store.messages.appendMessages([{ sessionId: 'child', seq: 1, role: 'assistant', kind: 'text', payload: { text }, ts: 1 }])
    event({ type: 'turn_complete' })
  }
  /** What an outcome's handlers start runs on resolved promises only */
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

  it('stop on the turn it gave interrupts it and lets the delegation go', async () => {
    const flow = flowWith()
    flow.startDelegation('caller>child', 'caller', 'child', target(), true)
    expect(await flow.agentSession('caller', { sessionId: 'child', action: 'stop' })).toEqual({ ok: true, state: 'stopped', sessionId: 'child', sessionName: 'Child', tool: 'claude' })
    expect(interrupted).toEqual(['child'])
    expect(children.delegations.size).toBe(0)
  })

  it('stop with nothing of the caller running says so and stops nothing', async () => {
    const flow = flowWith()
    expect(await flow.agentSession('caller', { sessionId: 'child', action: 'stop' })).toEqual({ ok: false, error: 'Nothing you gave "Child" is running.' })
    expect(interrupted).toEqual([])
  })

  it("a session another session started, or another project's, is not the caller's to work with", async () => {
    const flow = flowWith()
    meta.set('theirs', session('theirs', { askedBy: 'someone' }))
    meta.set('far', session('far', { askedBy: 'caller', projectId: 'p2' }))
    for (const id of ['theirs', 'far']) {
      expect(await flow.agentSession('caller', { sessionId: id, action: 'stop' })).toEqual({
        ok: false,
        error: `${id} is not a session this session started: you can stop or archive only sessions you started.`,
      })
    }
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
