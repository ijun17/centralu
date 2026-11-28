import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sessionLiveDefaults, type BackgroundTask, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import type { RoutedCard, SessionHandle } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import type { AnswerGiven } from '../mail/delegation.js'
import type { AgentRunWait } from './app-agents.js'
import { ChildOwnership, type Delegation } from './child-ownership.js'
import { DelegationFlow, type DelegationHost } from './delegation-flow.js'
import { REMOTE_AGENTS_KEY } from './remote-agents.js'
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

describe('the gates read before anything is started', () => {
  it('agent_session never acts on its own calling session', async () => {
    const flow = new DelegationFlow(hostWith({}))
    expect(await flow.agentSession('caller', { sessionId: 'caller', action: 'stop' })).toEqual({
      ok: false,
      error: 'agent_session cannot wait on, stop or delete its own calling session.',
    })
  })

  it('a handle that looks like a start request but is not one here says so', async () => {
    const flow = new DelegationFlow(hostWith({ meta, children }))
    const r = await flow.agentSession('caller', { sessionId: 'ag-gone', action: 'status' })
    expect(r).toMatchObject({ ok: false })
    expect(r.ok === false && r.error).toMatch(/^No start_agent request ag-gone of this session is open here/)
  })
})

describe('what a handoff gave away', () => {
  it('the original that stayed hears where the work went, and the heir is not refused', async () => {
    children.recordHandedOver('child', 'caller', 'heir')
    const flow = new DelegationFlow(hostWith({ meta, children }))
    const r = await flow.agentSession('caller', { sessionId: 'child', action: 'status' })
    expect(r).toEqual({
      ok: false,
      error:
        'A handoff gave "Child" [child] to the session that took over from this one, "Heir" [heir]. ' +
        'It answers to that session now: this session no longer follows it, and nothing was stopped.',
    })
    expect(handed(flow).handedOverAnswer('heir', 'child')).toBeUndefined()
  })

  // #1948: agent_session's send told it too; a mail send to that child must, rather than mail a session it no longer follows
  it('a mail send or note by the original that stayed hears where the work went, as agent_session did', async () => {
    children.recordHandedOver('child', 'caller', 'heir')
    const flow = new DelegationFlow(hostWith({ meta, children }))
    expect(await flow.actions.sendWork('caller', 'child', 'and the docs')).toMatchObject({ ok: false, error: expect.stringContaining('A handoff gave "Child" [child] to the session that took over from this one, "Heir" [heir].') })
    // A note too (#2493): plain mail would reach a child the original no longer follows
    expect(await flow.actions.sendNote('caller', 'child', 'fyi')).toMatchObject({ ok: false, error: expect.stringContaining('A handoff gave "Child" [child]') })
  })

  it('a wait the move ended always has an answer, even once the record is gone', () => {
    const flow = new DelegationFlow(hostWith({ meta, children }))
    expect(handed(flow).handedOverReply('caller', 'child')).toEqual({
      ok: false,
      error: '[child] was handed to another session, which follows it now: this session no longer does, and nothing was stopped.',
    })
  })
})

describe('the place a start holds', () => {
  it("a project's running children and its reserved starts count against the ceiling together", () => {
    // The store too: children on linked machines count under the ceiling (#1038), and none are recorded here
    const flow = new DelegationFlow(hostWith({ meta, children, store, uiPreferences: () => ({ agentCeiling: 2 }) as never, toolProfileOf: () => 'scoped' }))
    const ceiling = flow.starts.agentCeilingError.bind(flow.starts)
    const reserve = flow.starts.reservePlace.bind(flow.starts)
    expect(ceiling('caller', 'p1')).toBeNull()
    children.setDelegation('caller>child', { callerId: 'caller', sessionId: 'child', agent: true, settled: false } as unknown as Delegation)
    const place = reserve('caller', 'p1')
    if (!('release' in place)) throw new Error('no place')
    const full =
      '2 agents started by this project\'s sessions are already working, the most at once. Wait for one (agent_session(sessionId=…, action="wait")) or stop one, then try again.'
    expect(ceiling('caller', 'p1')).toBe(full)
    expect(reserve('caller', 'p1')).toEqual({ error: full })
    place.release()
    place.release()
    expect(ceiling('caller', 'p1')).toBeNull()
  })

  // #850: the Assistant reaches agent_session only through centralu_run, and a bare call it copied from here was refused
  it('names the wait in the form the Assistant calls it', () => {
    meta.set('orch', session('orch', { kind: 'orchestrator', projectId: null }))
    meta.set('kid', session('kid', { projectId: null }))
    children.setDelegation('orch>kid', { callerId: 'orch', sessionId: 'kid', agent: true, settled: false } as unknown as Delegation)
    const flow = new DelegationFlow(hostWith({ meta, children, store, uiPreferences: () => ({ agentCeiling: 1 }) as never, toolProfileOf: () => 'assistant' }))
    expect(flow.starts.agentCeilingError('orch', ASSISTANT_PLACE)).toBe(
      '1 agents you started are already working, the most at once. ' +
        'Wait for one (centralu_run(command="agent_session", args={sessionId: …, action: "wait"})) or stop one, then try again.',
    )
  })

  it('releasing a place twice gives back one place, not two', () => {
    const flow = new DelegationFlow(hostWith({ meta, children, store, uiPreferences: () => ({ agentCeiling: 3 }) as never, toolProfileOf: () => 'scoped' }))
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
  /** What the calls said they answered of a caller's task (`ChildOwnership.answered`): `how` absent, the task is left open; `taskId`, the task waited on */
  let answered: { callerId: string; childId: string; how?: AnswerGiven; taskId?: string }[] = []
  /** The mailbox says the caller's task joined the turn and is given again (`answerRecorder`, #2369): that turn's answer is not the task's */
  let givenAgain = false
  let agentRuns: Map<string, AgentRunWait>
  let readGrants: Map<string, Set<string>>
  let root: string

  beforeEach(() => {
    quitting = false
    running = []
    cards = []
    interrupted = []
    answered = []
    givenAgain = false
    children.onAnswered((callerId, childId, how, taskId) => {
      answered.push({ callerId, childId, ...(how ? { how } : {}), ...(taskId ? { taskId } : {}) })
      return !givenAgain
    })
    agentRuns = new Map()
    readGrants = new Map()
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
      readGrants,
      handles: new Map([['child', { interrupt: () => void interrupted.push('child') } as unknown as SessionHandle]]),
      get closing() {
        return quitting
      },
      autoBoundaryOpen: () => false,
      routedCards: () => cards,
      untilCard: () => ({ asked: new Promise<'asked'>((resolve) => (raiseCard = () => resolve('asked'))), done: () => {} }),
      ownTasksRunning: () => running,
      toolProfileOf: () => 'scoped',
      refusesDelegation: () => null,
      withdrawTasks: () => 0,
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

  it('a child that finished before the call waits is read once: its answer, the paths it names, and its task answered by the call', async () => {
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src', 'a.ts'), 'export {}\n')
    const inside = join(root, 'src', 'a.ts')
    const away = join(tmpdir(), 'cc-delegation-nowhere.ts')
    const flow = flowWith()
    const d = flow.startDelegation('caller>child', 'caller', 'child', target(), true)
    finishes(`Done. See ${inside} and ${away}.`)
    const r = await flow.awaitAgent('caller>child', d)
    expect(r).toMatchObject({ ok: true, state: 'done', sessionId: 'child', answer: expect.stringContaining('Done.'), readable: [inside], outside: [away], cleanUp: true })
    expect(readGrants.get('caller')).toEqual(new Set([inside]))
    await flush()
    // The call read the answer: it answers the task, so no last response answers it again
    expect(answered).toEqual([{ callerId: 'caller', childId: 'child', how: { ok: true, text: `Done. See ${inside} and ${away}.` } }])
    expect(children.delegations.size).toBe(0)
    expect(agentRuns.size).toBe(0)
  })

  it('a turn the task only joined does not answer it: the call reads as working, and the turn the task starts answers it (#2369)', async () => {
    givenAgain = true
    children.onDelegated(() => ({ taskId: 't2', withdraw: () => {} }))
    const flow = flowWith({ deliver: async () => {} })
    const { d } = flow.delegate({ key: 'caller>child', callerId: 'caller', sessionId: 'child', target: target(), agent: true, via: 'mail', task: 'Do it.', frame: 'Do it.' })
    finishes('Done with the work the turn began with.')
    expect(await flow.awaitAgent('caller>child', d)).toMatchObject({ ok: true, state: 'working', reported: true })
    expect(readGrants.size).toBe(0)
    // The mailbox is asked of the task this call gave, not the caller's newest (an earlier call's task may have started that turn)
    expect(answered).toEqual([{ callerId: 'caller', childId: 'child', how: { ok: true, text: 'Done with the work the turn began with.' }, taskId: 't2' }])
  })

  it('a turn that fails mid-way answers that it did not finish, and the call records that it told its caller', async () => {
    const flow = flowWith()
    const d = flow.startDelegation('caller>child', 'caller', 'child', target(), true)
    const waiting = flow.awaitAgent('caller>child', d)
    event({ type: 'message_delta' })
    event({ type: 'error', error: { code: 'internal', message: 'the CLI crashed', retryable: false } })
    expect(await waiting).toEqual({
      ok: false,
      error: '"Child" [child] did not finish: the agent\'s turn failed: the CLI crashed. Tell the person, or give it a clearer task.',
    })
    await flush()
    expect(answered).toEqual([{ callerId: 'caller', childId: 'child', how: { ok: false, error: expect.any(String) } }])
    expect(children.delegations.size).toBe(0)
  })

  it('a cancelled call stops the turn it gave and lets the delegation go', async () => {
    const flow = flowWith()
    const d = flow.startDelegation('caller>child', 'caller', 'child', target(), true)
    const call = new AbortController()
    const waiting = flow.awaitAgent('caller>child', d, call.signal)
    call.abort()
    expect(await waiting).toEqual({ ok: false, error: 'The call was cancelled, so "Child" was stopped.' })
    expect(interrupted).toEqual(['child'])
    expect(d.settled).toBe(true)
    expect(d.waiters).toBe(0)
    expect(children.delegations.size).toBe(0)
  })

  it('past the bound the call answers "working", and leaves the task open for the child to answer', async () => {
    const flow = flowWith()
    const d = flow.startDelegation('caller>child', 'caller', 'child', target(), true)
    expect(await flow.awaitAgent('caller>child', d, undefined, false, 1)).toMatchObject({ ok: true, state: 'working', reported: true })
    expect(answered).toEqual([])
    expect(children.delegations.get('caller>child')).toBe(d)
  })

  it('a card raised during the wait answers "asking", and leaves the task open for the turn going on without the call', async () => {
    const flow = flowWith()
    const d = flow.startDelegation('caller>child', 'caller', 'child', target(), true)
    const waiting = flow.awaitAgent('caller>child', d)
    const card = { card: 'c-1', requestId: 'r-1', kind: 'approval', detail: { kind: 'command', command: 'rm -rf build' }, answerable: true } as unknown as RoutedCard
    cards = [card]
    raiseCard()
    expect(await waiting).toMatchObject({ ok: true, state: 'asking', sessionId: 'child', cards: [card] })
    expect(answered).toEqual([])
    expect(d.settled).toBe(false)
  })

  it('a handoff during the wait ends it with where the work went, and the heir reads the answer and frees the turn (#693)', async () => {
    const flow = flowWith()
    const d = flow.startDelegation('caller>child', 'caller', 'child', target(), true)
    const original = flow.awaitAgent('caller>child', d)
    children.moveOwner('caller', 'heir', { sessions: ['child'], starts: [] }, () => {})
    expect(await original).toEqual({
      ok: false,
      error:
        'A handoff gave "Child" [child] to the session that took over from this one, "Heir" [heir]. ' +
        'It answers to that session now: this session no longer follows it, and nothing was stopped.',
    })
    const moved = children.delegations.get('heir>child')
    expect(moved).toBe(d)
    const heir = flow.awaitAgent('heir>child', moved!)
    finishes('all done')
    expect(await heir).toMatchObject({ ok: true, state: 'done', answer: 'all done' })
    await flush()
    // Released by the owner it has when it ends, not the one that gave it
    expect(children.delegations.size).toBe(0)
  })

  it("a turn that ends with the child's own work still running leaves the task open for that work's end (#721)", async () => {
    const flow = flowWith()
    const d = flow.startDelegation('caller>child', 'caller', 'child', target(), true)
    const waiting = flow.awaitAgent('caller>child', d)
    running = [{ id: 'bg-verify', kind: 'shell', description: 'pnpm verify', status: 'running' }]
    finishes('verify is running in the background')
    const r = await waiting
    expect(r).toMatchObject({ ok: true, state: 'done', answer: 'verify is running in the background', notice: expect.stringContaining('pnpm verify') })
    // No clean-up line: the work is not over
    expect(r).not.toHaveProperty('cleanUp')
    // Read, but not answered: the child's last response answers the task once that work ends
    expect(answered).toEqual([{ callerId: 'caller', childId: 'child' }])
  })

  // #850: the stop it names is one the caller can make; the Assistant reaches agent_session only through centralu_run
  it('names the stop of the held work in the form the caller calls it', async () => {
    const flow = flowWith({ toolProfileOf: () => 'assistant' })
    const d = flow.startDelegation('caller>child', 'caller', 'child', target(), true)
    const waiting = flow.awaitAgent('caller>child', d)
    running = [{ id: 'bg-verify', kind: 'shell', description: 'pnpm verify', status: 'running' }]
    finishes('verify is running in the background')
    expect(await waiting).toMatchObject({
      notice: expect.stringContaining('centralu_run(command="agent_session", args={action: "stop"}) on it stops that work and ends the wait.'),
    })
  })

  it('a send that fails leaves no wait, turn or delegation behind, and fails a wait that joined it (#839)', async () => {
    let joined: AgentRunWait | undefined
    const flow = flowWith({
      takesSendNow: () => true,
      uiPreferences: () => ({}) as never,
      assistantChild: () => false,
      deliver: async () => {
        // A wait of the caller's joins the new turn while the child wakes
        joined = agentRuns.get('child')
        throw new Error('the CLI is gone')
      },
    })
    expect(await flow.actions.sendWork('caller', 'child', 'and the tests')).toEqual({ ok: false, error: 'Could not send it: the CLI is gone' })
    expect(joined?.finished).toBe(true)
    expect(agentRuns.size).toBe(0)
    expect(children.delegations.size).toBe(0)
  })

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
        error: `${id} is not a session this session started. agent_session works only on sessions start_agent started from here.`,
      })
    }
  })

  // #2594: the session an archived id names is said only to a seat that reads it, and to the Assistant, which is told of the whole archive
  it('names an archived session only to a seat that reads it, or to the Assistant', async () => {
    const trash = { trashedSession: (id: string) => (id === 'gone' ? { session: session('gone', { name: 'Old work' }), record: { projectId: 'p1' }, deletedAt: 1 } : null) }
    const archive = Object.assign(Object.create(store) as Store, { trash })
    const said = async (profile: 'reader' | 'assistant', reads: boolean) =>
      flowWith({ store: archive, toolProfileOf: () => profile, tools: { readsSession: () => (reads ? { untrusted: false } : null) } }).agentSession('caller', { sessionId: 'gone', action: 'status' })
    expect(await said('reader', false)).toEqual({ ok: false, error: 'gone is not a session this session started. agent_session works only on sessions start_agent started from here.' })
    for (const [profile, reads] of [['reader', true], ['assistant', false]] as const) {
      expect(await said(profile, reads), profile).toEqual({ ok: false, error: expect.stringContaining('That id was the session "Old work", deleted since') })
    }
  })

  // #1948: another session's child on a linked machine was asked about and refused as work, not sent as mail
  it("mail to another session's child on a linked machine is plain mail, asked about by nobody", async () => {
    const asked: string[] = []
    store.settings.setAppSetting(REMOTE_AGENTS_KEY, JSON.stringify([{ sessionId: 'm1.c1', callerId: 'someone', machineId: 'm1', machine: 'Box', name: 'Child', tool: 'claude', project: 'app', startedAt: 1, sent: 'TASK' }]))
    const flow = flowWith({ refusesDelegation: (callerId: string) => (asked.push(callerId), null) })
    expect(await flow.actions.sendWork('caller', 'm1.c1', 'and the tests')).toBeNull()
    expect(asked).toEqual([])
  })

  // #2493: work and a note to the caller's own child share one check (`ownTarget`)
  it("refuses work and a note to the caller's own child on a linked machine when §7.4 refuses, before anything goes over the link", async () => {
    store.settings.setAppSetting(REMOTE_AGENTS_KEY, JSON.stringify([{ sessionId: 'm1.c1', callerId: 'caller', machineId: 'm1', machine: 'Box', name: 'Child', tool: 'claude', project: 'app', startedAt: 1, sent: 'TASK' }]))
    const flow = flowWith({ refusesDelegation: () => 'your project is not trusted', linkedReader: undefined })
    expect(await flow.actions.sendNote('caller', 'm1.c1', 'fyi')).toEqual({ ok: false, error: 'your project is not trusted' })
    expect(await flow.actions.sendWork('caller', 'm1.c1', 'and the tests')).toEqual({ ok: false, error: 'your project is not trusted' })
  })
})

// #1948: start_agent, ask_project, a fork and a mail send each gave work by a copy of their own; one way now, at its owner
describe('work is given one way', () => {
  it('no source but the flow itself registers a delegated turn: every giver goes through delegate', () => {
    const src = fileURLToPath(new URL('..', import.meta.url))
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !/\.test(-helpers)?\.ts$/.test(f))
    const callers = files.filter((f) => readFileSync(join(src, f), 'utf8').includes('.startDelegation('))
    expect(callers.map((f) => f.replaceAll('\\', '/'))).toEqual(['sessions/delegation-flow.ts'])
  })
})
