import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { START_TEXTS } from '../tools/start-texts.js'
import type { StartTold } from './start-facts.js'
import { sessionLiveDefaults, type SessionInfo } from '@cc/protocol'
import type { ChildRunResult, LinkedSessions } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import type { LinkedTasks, TaskStanding } from '../mail/linked-tasks.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { raceBound } from '../timing.js'
import { ChildOwnership } from './child-ownership.js'
import { RemoteAgents, REMOTE_AGENTS_KEY, linkedWords, type RemoteAgentsHost } from './remote-agents.js'
import { NO_WORDS } from './ask-project.js'
import { ProjectRegistry, type ProjectRegistryHost } from './project-registry.js'

/**
 * A child on a linked machine as the hub keeps it (#1038), over stand-ins for the link and the mailbox: what a start and a send rest on in the
 * caller, what they give the machine, what a wait reads, the list's state words, and a record an older build kept. Its work goes as mail across
 * the link (#1948 step 6); the real link and the real mail on both hosts are in links/linked-children-mail.test.ts.
 */

const CHILD = 'm1.c1'
const caller = { id: 'h1', name: 'Parent', projectId: 'p1', kind: 'worker', tool: 'claude', permissionPreset: 'normal', level: 1, ...sessionLiveDefaults() } as unknown as SessionInfo

/** The machine as the hub's reader sees it: one child, its state there and its background work as relayed */
class Machine {
  state = 'idle'
  /** What a start there made, and what was deleted */
  made = 0
  deleted: string[] = []
  interrupted = 0
  cut: { reason: string; at: number } | undefined
  reader(): LinkedSessions {
    return {
      read: async () => ({ ok: true, state: this.state, lines: [] }),
      list: async () => (this.made || this.listed ? [{ sessionId: CHILD, name: 'Child', project: 'app', state: this.state, tool: 'claude', preview: '', machine: 'Box', ...(this.cut ? { interruption: this.cut } : {}) }] : []),
      machineLinked: () => true,
      machineNamed: (n: string) => (n === 'Box' ? { id: 'm1', name: 'Box' } : null),
      lastWords: async () => ({ ok: true as const, text: 'the answer there', length: 0, seq: null }),
      cards: async () => ({ ok: true, cards: [] }),
      createSession: async () => {
        this.made++
        return { ok: true, sessionId: CHILD, name: 'Child' }
      },
      projects: async () => ({ projects: [{ id: 'm1.p', machineId: 'm1', machine: 'Box', name: 'app', path: '/app' }], away: [] }),
      origin: async () => ({ ok: true, origin: 'git@github.com:me/app.git' }),
      interrupt: async () => {
        this.interrupted++
        return { ok: true }
      },
      deleteSession: async (id: string) => {
        this.deleted.push(id)
        return { ok: true }
      },
    } as unknown as LinkedSessions
  }
  /** Listed though no start made it: a child the record names already */
  listed = false
}

/** The mailbox's work across the link, as `LinkedTasks` gives it: each task sent, and how each stands */
class Tasks {
  readonly sent: { callerId: string; childId: string; text: string; task: unknown }[] = []
  readonly standing = new Map<string, TaskStanding>()
  readonly withdrawn: string[] = []
  readonly gone: string[] = []
  refusal: string | null = null
  /** The link is down: each task is held there for it */
  held = false
  private readonly listeners = new Set<() => void>()
  private n = 0
  /** The report on task `id` comes back */
  report(id: string, s: TaskStanding): void {
    this.standing.set(id, s)
    for (const l of this.listeners) l()
  }
  api(): LinkedTasks {
    return {
      send: async (callerId, childId, text, task) => {
        if (this.refusal) return { ok: false, why: 'older', text: this.refusal }
        const id = `hub.m_${++this.n}`
        this.sent.push({ callerId, childId, text, task })
        this.standing.set(id, { state: 'open' })
        return { ok: true, messageId: id, to: 'Child', address: childId, computer: 'Box', ...(this.held ? { held: true as const } : {}) }
      },
      open: () => [...this.standing].reverse().find(([, s]) => s.state === 'open')?.[0],
      standing: (id) => this.standing.get(id) ?? { state: 'open' },
      lastAnswer: () => [...this.standing.values()].reverse().flatMap((s) => (s.state === 'reported' && s.answer ? [s.answer] : []))[0],
      settled: (id, boundMs, { signal, until } = {}) => {
        const reported = new Promise<'settled'>((resolve) => {
          const check = () => (this.standing.get(id) ?? { state: 'open' }).state !== 'open' && resolve('settled')
          this.listeners.add(check)
          check()
        })
        return raceBound(until ? Promise.race([reported, until.then(() => 'settled' as const)]) : reported, boundMs, signal)
      },
      asks: () => [],
      shown: (address) => address,
      refusal: () => this.refusal,
      keep: () => {},
      holdReports: () => () => {},
      withdrawAsks: () => 0,
      withdraw: (callerId) => {
        let n = 0
        for (const [id, s] of this.standing) {
          if (s.state !== 'open') continue
          this.standing.set(id, { state: 'ended', why: 'withdrawn' })
          n++
        }
        this.withdrawn.push(callerId)
        return n
      },
      gone: (childId) => void this.gone.push(childId),
    }
  }
}

let store: Store
let machine: Machine
let tasks: Tasks
let meta: Map<string, SessionInfo>
let told: string[]
/** What a test puts in place of the manager's members (its cards, its `auto` boundary) */
let more: Record<string, unknown>

function agents(): RemoteAgents {
  const children = new ChildOwnership(store)
  const host = {
    children,
    store,
    linkedReader: machine.reader(),
    linkedTasks: tasks.api(),
    meta,
    linkedReports: { tasksOf: () => linkedWork },
    notice: (_to: string, text: string) => void told.push(text),
    tellStart: (_to: string, t: StartTold) => void told.push(START_TEXTS.told(t)),
    startTexts: START_TEXTS,
    autoBoundaryOpen: () => false,
    emit: () => {},
    uiPreferences: () => ({}),
    adapters: new Map(),
    hostCards: { askHost: async () => 'allow' },
    files: { projectOrigin: async () => 'https://github.com/me/app' },
    closing: false,
    ...more,
  } as unknown as RemoteAgentsHost
  // The manager's project-trust gate over this host's store and its `auto` (#2159)
  const registry = new ProjectRegistry(host as unknown as ProjectRegistryHost)
  const ra = new RemoteAgents(Object.assign(host, { trustGate: (...a: Parameters<typeof registry.trustGate>) => registry.trustGate(...a) }))
  ra.machineTasks = () => true
  ra.restore()
  return ra
}
/** The child's background work as its machine last relayed it (`LinkedReports.tasksOf`) */
let linkedWork: { id: string; kind: string; description: string; status: string }[]

beforeEach(() => {
  store = new Store()
  store.projects.addProject({ id: 'p1', path: '/p', name: 'p' })
  store.projects.setProjectTrusted('p1', true)
  machine = new Machine()
  tasks = new Tasks()
  meta = new Map([[caller.id, caller]])
  told = []
  more = {}
  linkedWork = []
})
afterEach(() => store.close())

/**
 * A start. One behind the card answers "pending" at once (design §3), and how it ended is the notice its caller is told (design §12): read
 * back here as a result, `text` the started line, `error` the line that says why it was not started
 */
const start = async (ra: RemoteAgents, o: Record<string, unknown> = {}): Promise<ChildRunResult | { ok: true; text: string }> => {
  const r = await ra.startAgent('h1', { task: 'TASK-TEXT', machine: 'Box', ...o })
  if (!r.ok || r.state !== 'pending') return r
  const before = told.length
  await vi.waitFor(() => expect(told.length).toBeGreaterThan(before), { timeout: 15_000 * SLOW })
  const text = told.at(-1)!
  return text.startsWith('Started') ? { ok: true, text } : { ok: false, error: text }
}
const act = (ra: RemoteAgents, action: string, o: Record<string, unknown> = {}): Promise<ChildRunResult> =>
  ra.agentSession('h1', ra.of(CHILD)!, { sessionId: CHILD, action, ...o } as never)

/*
 * A start in a linked machine's project (design §6): a session there, never above the caller's preset and `normal` at most on the link, with the
 * task as mail across the link that needs its reply
 */
describe("a start in a linked machine's project", () => {
  const far = { id: 'm1.p9', name: 'far', machine: 'Box', machineId: 'm1', path: '/x', defaultTool: null }
  const made = (ra: RemoteAgents, o: Record<string, unknown> = {}, consent = false) => ra.startInProject('h1', { task: 'go', ...o }, far, consent)

  it("sends the task as mail that needs its reply, and names that mail; the caller's preset goes with the request", async () => {
    const ra = agents()
    meta.set('h1', { ...caller, permissionPreset: 'safe' })
    expect(await made(ra)).toMatchObject({ ok: true, state: 'working', sessionId: CHILD, taskMail: 'hub.m_1' })
    expect(tasks.sent).toEqual([{ callerId: 'h1', childId: CHILD, text: 'go', task: { origin: 'create_session' } }])
  })

  it("carries an auto caller's auto for that machine's own switch to take, normal at most otherwise", async () => {
    const seen: unknown[] = []
    const reader = machine.reader()
    more = { linkedReader: { ...reader, createSession: async (_p: unknown, o: unknown) => (seen.push(o), { ok: true, sessionId: CHILD, name: 'Child' }) } }
    const ra = agents()
    meta.set('h1', { ...caller, permissionPreset: 'auto' })
    await made(ra)
    meta.set('h1', { ...caller, permissionPreset: 'safe' })
    await made(ra)
    expect(seen).toEqual([{ tool: undefined, name: undefined, preset: 'normal', callerPreset: 'auto' }, { tool: undefined, name: undefined, preset: 'safe' }])
  })

  it('makes no worktree over the link, and asks nothing', async () => {
    const askHost = vi.fn(async () => 'allow')
    more = { hostCards: { askHost } }
    expect(await made(agents(), { worktree: true }, true)).toEqual({ ok: false, error: 'a worktree is made only in a project on this computer; "far" is on Box.' })
    expect(machine.made).toBe(0)
  })

  it('behind the pair card answers at once, and tells the caller how it ended', async () => {
    let allow: (v: { ok: true }) => void = () => {}
    more = { ensureProjectAccess: () => new Promise((resolve) => (allow = resolve)) }
    const ra = agents()
    expect(await made(ra, {}, true)).toMatchObject({ ok: true, state: 'pending' })
    expect(machine.made).toBe(0)
    allow({ ok: true })
    await vi.waitFor(() => expect(told).toHaveLength(1))
    expect(told[0]).toMatch(/^Started "Child" \(m1\.c1\) in far on Box, as your child\. The task went to it as hub\.m_1/)
  })
})

describe('the work a start gives a child on a linked machine (#1948 step 6)', () => {
  it("gives the start's task as it was written, as a task across the link from the caller (design §12: no frame)", async () => {
    const ra = agents()
    expect(await start(ra)).toMatchObject({ ok: true, text: expect.stringContaining(`Started "Child" (${CHILD}) in app on Box, as your child. The task went to it as hub.m_1`) })
    expect(tasks.sent).toEqual([{ callerId: 'h1', childId: CHILD, text: 'TASK-TEXT', task: { origin: 'start_agent' } }])
  })

  it("says that this computer's mail is not running, not that the machine is older, when there is no mail to carry the work", async () => {
    more = { linkedTasks: null }
    const without = agents()
    expect(await start(without)).toEqual({ ok: false, error: 'Nothing was made on Box: this computer gives work to another machine only by mail, and its mail is not running.' })
  })

  it('refuses a start on a machine that takes no tasks before its card, and makes nothing there', async () => {
    const askHost = vi.fn(async () => 'allow')
    more = { hostCards: { askHost } }
    const ra = agents()
    ra.machineTasks = () => false
    expect(await start(ra)).toEqual({ ok: false, error: 'Box runs an older Centralu, which takes no work from this computer. Update Centralu on Box, or start the session here.' })
    expect(askHost).not.toHaveBeenCalled()
    expect(machine.made).toBe(0)
  })

  it('keeps the child it made and says so when the machine did not take its task', async () => {
    const ra = agents()
    tasks.refusal = 'the link dropped'
    expect(await start(ra)).toEqual({ ok: false, error: `The session you started on "TASK-TEXT" was not started: The session "Child" [${CHILD}] was made on Box but did not take the task: the link dropped. Send it again by mail, or archive it with sessions(action="archive", args={sessionId: "${CHILD}"}). Needs no reply.` })
    expect(ra.of(CHILD)).toBeTruthy()
  })
})

/*
 * A build before #1948 step 6 kept what it owed the caller of the child's turn in the record (`owed`), with its own reading of whose each turn
 * there was. That report path is gone: the caller is told once where the child stands, and the old fields go
 */
describe('a record an older build kept', () => {
  const legacy = { sessionId: CHILD, callerId: 'h1', machineId: 'm1', machine: 'Box', name: 'Child', tool: 'claude', project: 'app', startedAt: 1 }

  it('tells the caller of a child it owed a report once, and drops the old fields', () => {
    store.settings.setAppSetting(REMOTE_AGENTS_KEY, JSON.stringify([{ ...legacy, owed: {}, whose: 'caller', sent: 'TASK', turn: 't1', given: [3], queued: [{ id: 'q', text: 'x' }] }]))
    agents()
    expect(told).toEqual([
      `Centralu was updated while "Child" on Box was working on a task from this session, so its report will not arrive. sessions(action="read", args={sessionId: "${CHILD}"}) shows where it stands.\n` +
        'Centralu was updated while a message from this session waited for "Child" on Box to be free. It was not sent; send again what still matters.',
    ])
    expect(JSON.parse(store.settings.appSetting(REMOTE_AGENTS_KEY)!)).toEqual([legacy])
    agents()
    expect(told).toHaveLength(1)
  })

  it('tells a caller of two such children once, in one notice', () => {
    store.settings.setAppSetting(REMOTE_AGENTS_KEY, JSON.stringify([{ ...legacy, owed: {} }, { ...legacy, sessionId: 'm1.c2', name: 'Other', owed: {} }]))
    agents()
    expect(told).toEqual([
      `Centralu was updated while "Child" on Box was working on a task from this session, so its report will not arrive. sessions(action="read", args={sessionId: "${CHILD}"}) shows where it stands.\n` +
        'Centralu was updated while "Other" on Box was working on a task from this session, so its report will not arrive. sessions(action="read", args={sessionId: "m1.c2"}) shows where it stands.',
    ])
  })

  it('tells the caller of messages it held for a busy child, owed nothing else, that they were not sent', () => {
    store.settings.setAppSetting(REMOTE_AGENTS_KEY, JSON.stringify([{ ...legacy, queued: [{ id: 'q1', text: 'x' }, { id: 'q2', text: 'y' }] }]))
    agents()
    expect(told).toEqual(['Centralu was updated while 2 messages from this session waited for "Child" on Box to be free. They were not sent; send again what still matters.'])
    expect(JSON.parse(store.settings.appSetting(REMOTE_AGENTS_KEY)!)).toEqual([legacy])
  })

  it('tells nobody of one it owed nothing, nor a caller that is gone, and drops the old fields all the same', () => {
    store.settings.setAppSetting(REMOTE_AGENTS_KEY, JSON.stringify([{ ...legacy, whose: 'other' }, { ...legacy, sessionId: 'm1.c2', callerId: 'gone', owed: {} }]))
    agents()
    expect(told).toEqual([])
    expect(JSON.parse(store.settings.appSetting(REMOTE_AGENTS_KEY)!)).toEqual([legacy, { ...legacy, sessionId: 'm1.c2', callerId: 'gone' }])
  })
})

/*
 * #1161: a reader from before `deleteAgentChild` (a build that predates it, a stand-in), or one whose call fails, deletes as it did before
 */
describe('a reader from before #1161, or one whose call fails', () => {
  const withReader = (extra: Partial<LinkedSessions>) => {
    const plain = Machine.prototype.reader.bind(machine)
    machine.reader = () => ({ ...plain(), ...extra })
    return agents()
  }

  it('deletes a worktree child as before when the reader has no deleteAgentChild, and answers when the call throws', async () => {
    let ra = withReader({})
    expect(await start(ra, { branch: 'feat-x' })).toMatchObject({ ok: true })
    expect(await act(ra, 'delete')).toMatchObject({ ok: true, state: 'deleted', notice: expect.stringContaining('its worktree there, on feat-x, stays') })
    ra = withReader({ deleteAgentChild: async () => { throw new Error('the link broke') } })
    expect(await start(ra, { branch: 'feat-x' })).toMatchObject({ ok: true })
    expect(await act(ra, 'delete')).toMatchObject({ ok: false, error: expect.stringContaining('the link broke') })
  })
})

/*
 * What a start and a send on a linked machine rest on in the caller (#1038, #2159): the checks of a local start, read again after the card
 * and before each send. An `auto` caller in an untrusted project is refused as any other (#2643)
 */
describe('what a start on a linked machine rests on in the caller', () => {
  /** The session manager's `auto` boundary as it is: open for an `auto` caller, logged when it names what it opens */
  const autoBoundaryOpen = (id: string, boundary?: string) => {
    if (meta.get(id)?.permissionPreset !== 'auto') return false
    if (boundary) console.error(`[permissions] auto session ${id}: ${boundary} allowed`)
    return true
  }
  const asAuto = () => meta.set(caller.id, { ...caller, permissionPreset: 'auto' })
  let log: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    log = vi.spyOn(console, 'error').mockImplementation(() => {})
    more = { autoBoundaryOpen }
  })
  afterEach(() => log.mockRestore())

  it('refuses a start whose project the person stopped trusting while its card stood, in the words of a local start', async () => {
    more = { autoBoundaryOpen, hostCards: { askHost: async () => (store.projects.setProjectTrusted('p1', false), 'allow') } }
    expect(await start(agents())).toMatchObject({ ok: false, error: expect.stringContaining('is not trusted, so starting agents is refused') })
    expect(tasks.sent).toEqual([])
  })

  it('refuses an auto caller in an untrusted project as any other, and logs no crossing (#2643)', async () => {
    store.projects.setProjectTrusted('p1', false)
    asAuto()
    expect(await start(agents())).toMatchObject({ ok: false, error: expect.stringContaining('is not trusted, so starting agents is refused') })
    expect(tasks.sent).toEqual([])
    expect(log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('starting agents'))).toEqual([])
  })

  // Who may start in which project (RV13): each condition, on each path that reads it, refused or let through
  const CONDITIONS: Record<string, { set: () => void; refused: string | null }> = {
    'a trusted project, normal': { set: () => {}, refused: null },
    'an untrusted project, normal': { set: () => store.projects.setProjectTrusted('p1', false), refused: 'is not trusted, so starting agents is refused' },
    'an untrusted project, auto': { set: () => (store.projects.setProjectTrusted('p1', false), asAuto()), refused: 'is not trusted, so starting agents is refused' },
    'its project no longer registered': { set: () => meta.set(caller.id, { ...caller, projectId: 'p-gone' }), refused: 'no longer registered' },
    'at the deepest level': { set: () => meta.set(caller.id, { ...caller, level: 2 }), refused: 'the deepest the person allows' },
  }
  const PATHS: Record<string, (set: () => void) => ReturnType<typeof start>> = {
    'a start, before its card': async (set) => (set(), start(agents())),
    'a start, while its card stands': async (set) => {
      more = { autoBoundaryOpen, hostCards: { askHost: async () => (set(), 'allow') } }
      return start(agents())
    },
  }
  describe.each(Object.keys(PATHS))('%s', (path) => {
    it.each(Object.keys(CONDITIONS))('%s', async (name) => {
      const { set, refused } = CONDITIONS[name]!
      const r = await PATHS[path]!(set)
      if (refused) expect(r).toMatchObject({ ok: false, error: expect.stringContaining(refused) })
      else expect(r).toMatchObject({ ok: true })
    })
  })

  // The Assistant's place is no project (`''`), and a caller of a linked machine's agent is a project's session: one that reads as the Assistant by
  // the time its card is answered has no project registered, not the Assistant's place to start from (`|| null`, not `?? null`)
  const turnsAssistant = () => meta.set(caller.id, { ...caller, kind: 'orchestrator', projectId: '' } as unknown as SessionInfo)

  it('does not read a caller that became the Assistant while its card stood as the Assistant starting an agent', async () => {
    more = { autoBoundaryOpen, hostCards: { askHost: async () => (turnsAssistant(), 'allow') } }
    expect(await start(agents())).toMatchObject({ ok: false, error: expect.stringContaining('no longer registered') })
    expect(tasks.sent).toEqual([])
  })

  it('refuses a start whose caller is gone once its card is answered', async () => {
    more = { autoBoundaryOpen, hostCards: { askHost: async () => (meta.delete(caller.id), 'allow') } }
    expect(await start(agents())).toMatchObject({ ok: false, error: expect.stringContaining('The session that asked is no longer here') })
    expect(tasks.sent).toEqual([])
  })
})

describe("the answer of a task on a linked machine (`linkedWords`, #1812)", () => {
  const reading = (text: string | Error): Pick<LinkedSessions, 'lastWords'> => ({
    lastWords: async () => (text instanceof Error ? { ok: false as const, error: text.message } : { ok: true as const, text, length: text.length, seq: 9 }),
  })
  const words = (reader: Pick<LinkedSessions, 'lastWords'> | null, kept: string | undefined) => linkedWords(reader as LinkedSessions | null, CHILD, 'c1', kept)

  it("is the report's words; the session's last words there only when they are its, which give it whole", async () => {
    expect(await words(reading('a later turn: the person asked something else'), 'the branch builds')).toBe('the branch builds')
    expect(await words(reading('the branch builds, and every test passes'), 'the branch builds…')).toBe('the branch builds, and every test passes')
  })

  it('says a turn that kept no words said nothing, whatever the session said later', async () => {
    expect(await words(reading('a later turn'), undefined)).toBe(NO_WORDS)
    expect(await words(null, '')).toBe(NO_WORDS)
  })

  it('names the read that shows the rest of a cut answer it cannot read there', async () => {
    expect(await words(reading(new Error('Box is not reachable right now')), 'the branch builds…')).toBe(`the branch builds…[the rest is cut here; sessions(action="read", args={sessionId: "${CHILD}"}) reads it whole]`)
    expect(await words(null, 'the branch builds')).toBe('the branch builds')
  })
})
