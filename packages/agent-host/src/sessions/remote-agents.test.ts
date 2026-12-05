import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { START_TEXTS } from '../tools/start-texts.js'
import { REMOTE_START_TEXTS } from '../tools/remote-texts.js'
import type { AcrossFact } from '../mail/across-core.js'
import type { StartTold } from './start-facts.js'
import { sessionLiveDefaults, type SessionInfo } from '@cc/protocol'
import type { ChildRunResult, LinkedSessions, OrchestratedSession } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import type { LinkedTasks, TaskStanding } from '../mail/linked-tasks.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { raceBound } from '../timing.js'
import { ChildOwnership } from './child-ownership.js'
import { RemoteAgents, REMOTE_AGENTS_KEY, type RemoteAgentsHost } from './remote-agents.js'
import type { StartPlace } from './ports.js'
import { REGISTRY_TEXTS } from '../tools/project-texts.js'
import { ProjectRegistry, type ProjectRegistryHost } from './project-registry.js'

/** The task mail's link dropped */
const DROPPED: AcrossFact = { fact: 'away', computer: 'Box' }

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
  cut: OrchestratedSession['interruption']
  /** Typed by the members it fakes, so a change to one of them breaks the build here */
  reader(): Pick<LinkedSessions, 'read' | 'list' | 'machineLinked' | 'machineNamed' | 'createSession' | 'projects' | 'origin' | 'interrupt' | 'deleteSession'> {
    return {
      read: async () => ({ ok: true, state: this.state, lines: [] }),
      list: async () => (this.made || this.listed ? [{ sessionId: CHILD, name: 'Child', project: 'app', state: this.state, tool: 'claude', preview: '', machine: 'Box', ...(this.cut ? { interruption: this.cut } : {}) }] : []),
      machineLinked: () => true,
      machineNamed: (n: string) => (n === 'Box' ? { id: 'm1', name: 'Box' } : null),
      createSession: async () => {
        this.made++
        return { ok: true, sessionId: CHILD, name: 'Child' }
      },
      projects: async () => ({ projects: [{ id: 'm1.p', machineId: 'm1', machine: 'Box', name: 'app', path: '/app', defaultTool: null }], away: [], machines: [{ machine: 'Box', machineId: 'm1' }] }),
      origin: async () => ({ ok: true, origin: 'git@github.com:me/app.git' }),
      interrupt: async () => {
        this.interrupted++
        return { ok: true }
      },
      deleteSession: async (id: string) => {
        this.deleted.push(id)
        return { ok: true }
      },
    }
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
  refusal: AcrossFact | null = null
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
        if (this.refusal) return { ok: false, why: 'link_down', said: this.refusal }
        const id = `hub.m_${++this.n}`
        this.sent.push({ callerId, childId, text, task })
        this.standing.set(id, { state: 'open' })
        return { ok: true, messageId: id, to: 'Child', address: childId, computer: 'Box' }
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
    remoteTexts: REMOTE_START_TEXTS,
    registryTexts: REGISTRY_TEXTS,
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
const start = async (ra: RemoteAgents, o: Record<string, unknown> = {}, place: StartPlace = ownPlace()): Promise<ChildRunResult | { ok: true; text: string }> => {
  const r = await ra.start('h1', { task: 'TASK-TEXT', machine: 'Box', ...o }, place)
  if (!r.ok || r.state !== 'pending') return r
  const before = told.length
  await vi.waitFor(() => expect(told.length).toBeGreaterThan(before), { timeout: 15_000 * SLOW })
  const text = told.at(-1)!
  return text.startsWith('Started') ? { ok: true, text } : { ok: false, error: text }
}
/** The place sessions-across.ts gives a start that names no project: the caller's own, if it is registered */
const ownPlace = (): StartPlace => {
  const own = store.projects.listProjects().find((p) => p.id === meta.get('h1')?.projectId)
  return { here: own ? { id: own.id, name: own.name } : null, consent: false }
}

/*
 * A start in a linked machine's project (design §6): a session there, never above the caller's preset and `normal` at most on the link, with the
 * task as mail across the link that needs its reply
 */
describe("a start in a linked machine's project", () => {
  const far = { id: 'm1.p9', name: 'far', machine: 'Box', machineId: 'm1', path: '/x', defaultTool: null }
  const made = (ra: RemoteAgents, o: Record<string, unknown> = {}, consent = false) => ra.start('h1', { task: 'go', ...o }, { here: null, there: far, consent })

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
    expect(seen).toEqual([{ preset: 'normal', callerPreset: 'auto' }, { preset: 'safe' }])
  })

  // §2 item 6: W20 "in Centralu on ijun1, in a new worktree"
  it('makes it in a new worktree there when asked, on a branch named from its task', async () => {
    const seen: unknown[] = []
    const reader = machine.reader()
    more = { linkedReader: { ...reader, createSession: async (_p: unknown, o: unknown) => (seen.push(o), { ok: true, sessionId: CHILD, name: 'Child' }) } }
    expect(await made(agents(), { worktree: true })).toMatchObject({ ok: true, state: 'working', sessionId: CHILD })
    expect(seen).toEqual([{ preset: 'normal', worktreeBranch: expect.stringMatching(/^centralu\/go-/) }])
  })

  it("answers a task mail that failed with its error as it is (owner 12-05 Q2)", async () => {
    tasks.refusal = DROPPED
    expect(await made(agents())).toEqual({ ok: false, error: REMOTE_START_TEXTS.taskRefused(DROPPED) })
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

  it('keeps the child it made and answers the task mail that failed with its error as it is (owner 12-05 Q2)', async () => {
    const ra = agents()
    tasks.refusal = DROPPED
    expect(await start(ra)).toEqual({ ok: false, error: START_TEXTS.told({ notStarted: { task: 'TASK-TEXT', why: REMOTE_START_TEXTS.taskRefused(DROPPED) } }) })
    expect(ra.of(CHILD)).toBeTruthy()
  })
})

/*
 * The project a start with `machine` makes its child in (S3-18, end-S1 pass §2 item 4): the machine's checkout of the project placed, the
 * caller's own when it names none; with none at all, refused. The linked project named, on that machine, is the start in its project
 */
describe('the project a start on a machine goes to', () => {
  it('is the checkout there of another project named, which is gated as its own', async () => {
    store.projects.addProject({ id: 'p2', path: '/p2', name: 'other' })
    expect(await start(agents(), {}, { here: { id: 'p2', name: 'other' }, consent: false })).toMatchObject({ ok: false, error: expect.stringContaining('"other" is not trusted') })
    store.projects.setProjectTrusted('p2', true)
    expect(await start(agents(), {}, { here: { id: 'p2', name: 'other' }, consent: false })).toMatchObject({ ok: true, text: expect.stringContaining('in app on Box') })
  })

  it('is refused for a caller with no project that names none, as the Assistant (owner question, S3-18)', async () => {
    meta.set('h1', { ...caller, projectId: null, kind: 'assistant' })
    expect(await start(agents())).toEqual({ ok: false, error: REMOTE_START_TEXTS.machineNeedsProject })
    expect(machine.made).toBe(0)
  })

  it("is the Assistant's too once it names a project", async () => {
    meta.set('h1', { ...caller, projectId: null, kind: 'assistant' })
    expect(await start(agents(), {}, { here: { id: 'p1', name: 'p' }, consent: false })).toMatchObject({ ok: true, text: expect.stringContaining('in app on Box') })
  })

  it('is the linked project named when it is on that machine, made there with no checkout looked for', async () => {
    const far = { id: 'm1.p9', name: 'far', machine: 'Box', machineId: 'm1', path: '/x', defaultTool: null }
    const origin = vi.fn(async () => ({ ok: true, origin: null }))
    more = { linkedReader: { ...machine.reader(), origin } }
    expect(await start(agents(), {}, { here: null, there: far, consent: false })).toMatchObject({ ok: true, state: 'working', sessionId: CHILD })
    expect(origin).not.toHaveBeenCalled()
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
    'its project no longer registered': { set: () => meta.set(caller.id, { ...caller, projectId: 'p-gone' }), refused: 'starts in a project there' },
    'at the deepest level': { set: () => meta.set(caller.id, { ...caller, level: 2 }), refused: 'the deepest the person allows' },
  }
  const PATHS: Record<string, (set: () => void) => ReturnType<typeof start>> = {
    'a start, before its card': async (set) => (set(), start(agents())),
  }
  describe.each(Object.keys(PATHS))('%s', (path) => {
    it.each(Object.keys(CONDITIONS))('%s', async (name) => {
      const { set, refused } = CONDITIONS[name]!
      const r = await PATHS[path]!(set)
      if (refused) expect(r).toMatchObject({ ok: false, error: expect.stringContaining(refused) })
      else expect(r).toMatchObject({ ok: true })
    })
  })
})
