import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { START_TEXTS, startedText } from '../../tools/start-texts.js'
import { REMOTE_START_TEXTS } from '../../tools/remote-texts.js'
import type { AcrossFact } from '../../kernel/across-fact.js'
import { DEFAULT_UI_PREFERENCES, sessionLiveDefaults, type SessionInfo, type StartForHubParams } from '@cc/protocol'
import type { ChildRunResult } from '../port.js'
import type { LinkedSessions } from '../../kernel/linked-sessions.js'
import type { OrchestratedSession } from '../../kernel/linked-sessions.js'
import { Store } from '../../dev-services/store.js'
import type { LinkedMail } from '../../mail/port.js'
import { RemoteAgents, type RemoteAgentsHost } from './remote-agents.js'
import type { StartPlace } from '../ports.js'
import { startOutcome } from '../local-ports.js'
import { REGISTRY_TEXTS } from '../../tools/project-texts.js'
import type { ProjectRegistryHost } from '../../projects/port.js'
import { registryOver } from '../../projects/projects.test-helpers.js'
import { modulesOver } from '../other-modules.test-helpers.js'

const DROPPED: AcrossFact = { fact: 'away', computer: 'Box' }

const CHILD = 'm1.c1'
const caller = { id: 'h1', name: 'Parent', projectId: 'p1', kind: 'worker', tool: 'claude', level: 1, ...sessionLiveDefaults() } as unknown as SessionInfo

class Machine {
  state = 'idle'
  deleted: string[] = []
  interrupted = 0
  cut: OrchestratedSession['interruption']
  starts: { machineId: string; params: StartForHubParams }[] = []
  answer: Awaited<ReturnType<LinkedSessions['startAgent']>> | null = null
  get places() {
    return this.starts.flatMap(({ params }) => ('place' in params.where ? [params.where.place] : []))
  }
  reader(): Pick<LinkedSessions, 'read' | 'list' | 'machineLinked' | 'machineNamed' | 'startAgent' | 'projects' | 'interrupt' | 'deleteSession'> {
    return {
      read: async () => ({ ok: true, state: this.state, lines: [] }),
      list: async () => (this.starts.length || this.listed ? [{ sessionId: CHILD, name: 'Child', project: 'app', state: this.state, tool: 'claude', preview: '', machine: 'Box', ...(this.cut ? { interruption: this.cut } : {}) }] : []),
      machineLinked: () => true,
      machineNamed: (n: string) => (n === 'Box' ? { id: 'm1', name: 'Box' } : n === 'Far' ? { id: 'm2', name: 'Far' } : null),
      startAgent: async (machineId, params) => {
        this.starts.push({ machineId, params })
        return this.answer ?? { ok: true, sessionId: CHILD, name: 'Child', tool: 'claude', note: 'its worktree is a new clone' }
      },
      projects: async () => ({ projects: [{ id: 'm1.p', machineId: 'm1', machine: 'Box', name: 'app', path: '/app', defaultTool: null }], away: [], machines: [{ machine: 'Box', machineId: 'm1' }] }),
      interrupt: async () => {
        this.interrupted++
        return { ok: true }
      },
      deleteSession: async (id: string) => {
        this.deleted.push(id)
        return { ok: true, end: null }
      },
    }
  }
  listed = false
}

class Mail {
  readonly sent: { callerId: string; childId: string; text: string }[] = []
  readonly gone: string[] = []
  refusal: AcrossFact | null = null
  private n = 0
  api(): LinkedMail {
    return {
      send: async (callerId, childId, text) => {
        if (this.refusal) return { ok: false, why: 'link_down', said: this.refusal }
        this.sent.push({ callerId, childId, text })
        return { ok: true, messageId: `hub.m_${++this.n}`, to: 'Child', address: childId, computer: 'Box', ended: null, withdrawn: [] }
      },
      gone: (childId) => void this.gone.push(childId),
    }
  }
}

let store: Store
let machine: Machine
let mail: Mail
let meta: Map<string, SessionInfo>
let told: string[]
let more: Record<string, unknown>
let linkedMail: ReturnType<typeof mail.api> | null
let remote: { isRepo: boolean; origin: string | null }

function agents(): RemoteAgents {
  const host = {
    store,
    linkedReader: () => machine.reader(),
    meta,
    startTexts: START_TEXTS,
    remoteTexts: REMOTE_START_TEXTS,
    registryTexts: REGISTRY_TEXTS,
    emit: () => {},
    adapters: new Map(),
    ...more,
  } as unknown as RemoteAgentsHost
  const registry = registryOver(host as unknown as ProjectRegistryHost)
  const ra = new RemoteAgents(
    host,
    () => ({ toolRegistry: { defaultToolFor: (id) => store.projects.listProjects().find((p) => p.id === id)?.defaultTool ?? null } }),
    modulesOver({
      mail: { view: { linkedMail, notice: (_to: string, text: string) => told.push(text) > 0 } },
      preferences: { store: { uiPreferences: () => DEFAULT_UI_PREFERENCES } },
      projects: { registry, files: { projectRemote: async () => remote } },
    }),
  )
  ra.restore()
  return ra
}

beforeEach(() => {
  store = new Store()
  store.projects.addProject({ id: 'p1', path: '/p', name: 'p' })
  store.projects.setProjectTrusted('p1', true)
  machine = new Machine()
  mail = new Mail()
  linkedMail = mail.api()
  remote = { isRepo: true, origin: 'https://user:secret@github.com/me/app.git' }
  meta = new Map([[caller.id, caller]])
  told = []
  more = {}
})
afterEach(() => store.close())

const start = async (ra: RemoteAgents, o: Record<string, unknown> = {}, place: StartPlace = ownPlace()): Promise<ChildRunResult | { ok: true; text: string }> => {
  const r = await ra.start('h1', { task: 'TASK-TEXT', machine: 'Box', ...o }, place)
  if (!r.ok || !place.here) return r
  const said = startOutcome(r, { project: place.here.name, machine: 'Box', worktree: true })
  return said.state === 'started' ? { ok: true, text: startedText(said) } : r
}
const ownPlace = (): StartPlace => {
  const own = store.projects.listProjects().find((p) => p.id === meta.get('h1')?.projectId)
  return { here: own ? { id: own.id, name: own.name } : null }
}

describe("a start in a linked machine's project", () => {
  const far = { id: 'm1.p9', name: 'far', machine: 'Box', machineId: 'm1', path: '/x', defaultTool: null }
  const made = (ra: RemoteAgents, o: Record<string, unknown> = {}) => ra.start('h1', { task: 'go', ...o }, { here: null, there: far })

  it("sends the task as mail that needs its reply, and names that mail", async () => {
    const ra = agents()
    expect(await made(ra)).toMatchObject({ ok: true, state: 'working', sessionId: CHILD, taskMail: 'hub.m_1' })
    expect(mail.sent).toEqual([{ callerId: 'h1', childId: CHILD, text: 'go' }])
  })

  it("keeps the child as the caller's, as a start on a machine does: its record, and its owner told to the windows", async () => {
    const events: unknown[] = []
    more = { emit: (e: unknown) => void events.push(e) }
    const ra = agents()
    await made(ra)
    expect(ra.of(CHILD)).toMatchObject({ callerId: 'h1', machineId: 'm1', project: 'far' })
    expect(events).toContainEqual({ type: 'session_owner', sessionId: CHILD, askedBy: 'h1', parentSessionId: null })
  })

  it("answers a task mail that failed with its error as it is (owner 12-05 Q2)", async () => {
    mail.refusal = DROPPED
    expect(await made(agents())).toEqual({ ok: false, error: REMOTE_START_TEXTS.taskRefused(DROPPED) })
  })
})

describe('a place a start makes on a machine', () => {
  it("sends the facts of the caller and its project, and leaves every choice to the machine", async () => {
    store.projects.setProjectToolDefaults('p1', 'claude', { model: 'opus', effort: 'high' })
    store.projects.setWorktreeSetup('p1', { command: 'make setup', copyFiles: ['.env'] })
    meta.set('h1', { ...caller, worktree: { path: '/w', branch: 'work' } })
    meta.set('h2', { ...caller, id: 'h2', name: 'Helper here', askedBy: 'h1' })
    const ra = agents()
    const r = await start(ra, { difficulty: 'heavy', lsp: false })
    await start(ra)
    expect(machine.starts[0]).toEqual({
      machineId: 'm1',
      params: {
        where: { place: { project: { id: 'p1', name: 'p' }, git: 'https://github.com/me/app.git', callerBranch: 'work', trunk: undefined, settings: { defaultTool: null, defaultModels: { claude: { model: 'opus', effort: 'high' } }, worktreeSetup: { command: 'make setup', copyFiles: ['.env'] } } } },
        asked: { task: 'TASK-TEXT', tool: undefined, model: undefined, effort: undefined, difficulty: 'heavy', lsp: false, name: undefined },
        caller: { tool: 'claude', siblings: ['Helper here'], assistant: false },
        level: 2,
        startTexts: [],
      },
    })
    expect(machine.starts[1]!.params.caller.siblings).toEqual(['Child', 'Helper here'])
    expect(r).toEqual({ ok: true, text: expect.stringContaining('in p on Box, in a new worktree, as your child.') })
    expect(r).toEqual({ ok: true, text: expect.stringContaining('its worktree is a new clone') })
    expect(JSON.stringify([r, machine.starts])).not.toContain('secret')
    expect(ra.of(CHILD)).toMatchObject({ callerId: 'h1', project: 'p' })
  })

  it.each([
    ['an https token as the user', 'https://ghp_TOKEN@github.com/me/app.git', 'https://github.com/me/app.git'],
    ['an http user and password with an @ in it', 'http://me:p@ss@git.example.com:8080/me/app.git', 'http://git.example.com:8080/me/app.git'],
    ['an https address with no sign-in', 'https://github.com/me/app.git', 'https://github.com/me/app.git'],
    ['an scp-style ssh address', 'git@github.com:me/app.git', 'git@github.com:me/app.git'],
    ['an ssh:// address', 'ssh://git@github.com/me/app.git', 'ssh://git@github.com/me/app.git'],
  ])('sends %s as the machine is to clone it', async (_what, origin, sent) => {
    remote = { isRepo: true, origin }
    await start(agents())
    expect(machine.places.map((p) => p.git)).toEqual([sent])
  })

  it.each([
    ['not a git repository', { isRepo: false, origin: null }, 'not_git'],
    ['no origin', { isRepo: true, origin: null }, 'no_origin'],
    ['a local folder as its origin', { isRepo: true, origin: '/Users/me/app' }, 'local_origin'],
  ] as const)('is refused for a project with %s before anything is asked or made', async (_what, given, why) => {
    remote = given
    expect(await start(agents())).toEqual({ ok: false, error: REMOTE_START_TEXTS.cannotCopy('Box', why) })
    expect(machine.places).toEqual([])
    expect(machine.starts).toEqual([])
  })

  it.each([
    ['a start that failed there', { ok: false, said: { fact: 'failed', computer: 'Box', cause: 'There is no repository at the address.' } } as const, 'Box could not do it: There is no repository at the address.'],
    ['a machine that went away', { ok: false, said: DROPPED } as const, REMOTE_START_TEXTS.notStarted(DROPPED)],
  ])('says so for %s, and keeps no record', async (_what, answer, said) => {
    machine.answer = answer
    const ra = agents()
    expect(await start(ra)).toEqual({ ok: false, error: said })
    expect(ra.of(CHILD)).toBeUndefined()
  })

  it('makes no place for an untrusted project: the start is refused as any start in it is', async () => {
    store.projects.setProjectTrusted('p1', false)
    expect(await start(agents())).toMatchObject({ ok: false, error: expect.stringContaining('"p" is not trusted') })
    expect(machine.places).toEqual([])
  })
})

describe('the work a start gives a child on a linked machine (#1948 step 6)', () => {
  it("gives the start's task as it was written, as mail across the link from the caller that needs its reply (no frame)", async () => {
    const ra = agents()
    expect(await start(ra)).toMatchObject({ ok: true, text: expect.stringContaining(`Started "Child" (${CHILD}) in p on Box, in a new worktree, as your child. The task went to it as hub.m_1`) })
    expect(mail.sent).toEqual([{ callerId: 'h1', childId: CHILD, text: 'TASK-TEXT' }])
  })

  it("says that this computer's mail is not running, not that the machine is older, when there is no mail to carry the work", async () => {
    linkedMail = null
    const without = agents()
    expect(await start(without)).toEqual({ ok: false, error: 'Nothing was made on Box: this computer gives work to another machine only by mail, and its mail is not running.' })
  })

  it('keeps the child it made and answers the task mail that failed with its error as it is (owner 12-05 Q2)', async () => {
    const ra = agents()
    mail.refusal = DROPPED
    expect(await start(ra)).toEqual({ ok: false, error: REMOTE_START_TEXTS.taskRefused(DROPPED) })
    expect(ra.of(CHILD)).toBeTruthy()
  })
})

describe('the project a start on a machine goes to', () => {
  it('is a place of the project placed, gated by its trust; a caller whose project is gone is told so', async () => {
    store.projects.addProject({ id: 'p2', path: '/p2', name: 'other' })
    expect(await start(agents(), {}, { here: { id: 'p2', name: 'other' } })).toMatchObject({ ok: false, error: expect.stringContaining('"other" is not trusted') })
    store.projects.setProjectTrusted('p2', true)
    expect(await start(agents(), {}, { here: { id: 'p2', name: 'other' } })).toMatchObject({ ok: true, text: expect.stringContaining('in other on Box') })
    expect(machine.places.map((p) => p.project)).toEqual([{ id: 'p2', name: 'other' }])
    expect(await start(agents(), {}, { here: null })).toEqual({ ok: false, error: START_TEXTS.startProjectGone(false) })
    expect(machine.places).toHaveLength(1)
  })

  it('is refused for the Assistant, which has no project, with the way to create in one', async () => {
    meta.set('h1', { ...caller, projectId: null, kind: 'assistant' })
    expect(await start(agents())).toEqual({ ok: false, error: REMOTE_START_TEXTS.machineNeedsProject(true) })
    expect(REMOTE_START_TEXTS.machineNeedsProject(true)).toContain('sessions(action="create"')
    expect(machine.starts).toEqual([])
  })

  it('is refused for another session with no project, without the way to create, which only the Assistant has', async () => {
    meta.set('h1', { ...caller, projectId: null })
    expect(await start(agents())).toEqual({ ok: false, error: REMOTE_START_TEXTS.machineNeedsProject(false) })
    expect(REMOTE_START_TEXTS.machineNeedsProject(false)).not.toContain('create')
    expect(machine.starts).toEqual([])
  })

  it('is the linked project named when it is on that machine, made there for the Assistant with no place made', async () => {
    const far = { id: 'm1.p9', name: 'far', machine: 'Box', machineId: 'm1', path: '/x', defaultTool: null }
    expect(await start(agents(), { machine: undefined }, { here: null, there: far })).toMatchObject({ ok: true, state: 'working', sessionId: CHILD })
    expect(machine.places).toEqual([])
  })
})

describe('a record an older build kept', () => {
  const legacy = { sessionId: CHILD, callerId: 'h1', machineId: 'm1', machine: 'Box', name: 'Child', tool: 'claude', project: 'app', startedAt: 1 }

  it('tells the caller of a child it owed a report once, and drops the old fields', () => {
    store.settings.setRemoteAgents([{ ...legacy, owed: {}, whose: 'caller', sent: 'TASK', turn: 't1', given: [3], queued: [{ id: 'q', text: 'x' }] }])
    agents()
    expect(told).toEqual([
      `Centralu was updated while "Child" on Box was working on a task from this session, so its report will not arrive. sessions(action="read", args={sessionId: "${CHILD}"}) shows where it stands.\n` +
        'Centralu was updated while a message from this session waited for "Child" on Box to be free. It was not sent; send again what still matters.',
    ])
    expect(JSON.parse(store.settings.remoteAgents()!)).toEqual([legacy])
    agents()
    expect(told).toHaveLength(1)
  })

  it('tells a caller of two such children once, in one notice', () => {
    store.settings.setRemoteAgents([{ ...legacy, owed: {} }, { ...legacy, sessionId: 'm1.c2', name: 'Other', owed: {} }])
    agents()
    expect(told).toEqual([
      `Centralu was updated while "Child" on Box was working on a task from this session, so its report will not arrive. sessions(action="read", args={sessionId: "${CHILD}"}) shows where it stands.\n` +
        'Centralu was updated while "Other" on Box was working on a task from this session, so its report will not arrive. sessions(action="read", args={sessionId: "m1.c2"}) shows where it stands.',
    ])
  })

  it('tells the caller of messages it held for a busy child, owed nothing else, that they were not sent', () => {
    store.settings.setRemoteAgents([{ ...legacy, queued: [{ id: 'q1', text: 'x' }, { id: 'q2', text: 'y' }] }])
    agents()
    expect(told).toEqual(['Centralu was updated while 2 messages from this session waited for "Child" on Box to be free. They were not sent; send again what still matters.'])
    expect(JSON.parse(store.settings.remoteAgents()!)).toEqual([legacy])
  })

  it('tells nobody of one it owed nothing, nor a caller that is gone, and drops the old fields all the same', () => {
    store.settings.setRemoteAgents([{ ...legacy, whose: 'other' }, { ...legacy, sessionId: 'm1.c2', callerId: 'gone', owed: {} }])
    agents()
    expect(told).toEqual([])
    expect(JSON.parse(store.settings.remoteAgents()!)).toEqual([legacy, { ...legacy, sessionId: 'm1.c2', callerId: 'gone' }])
  })
})

describe('what a start on a linked machine rests on in the caller', () => {
  const asAuto = () => meta.set(caller.id, { ...caller })
  let log: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    log = vi.spyOn(console, 'error').mockImplementation(() => {})
    more = {}
  })
  afterEach(() => log.mockRestore())

  it('refuses an auto caller in an untrusted project as any other, and logs no crossing (#2643)', async () => {
    store.projects.setProjectTrusted('p1', false)
    asAuto()
    expect(await start(agents())).toMatchObject({ ok: false, error: expect.stringContaining('is not trusted, so starting agents is refused') })
    expect(mail.sent).toEqual([])
    expect(log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('starting agents'))).toEqual([])
  })

  const CONDITIONS: Record<string, { set: () => void; refused: string | null }> = {
    'a trusted project, ask': { set: () => {}, refused: null },
    'an untrusted project, ask': { set: () => store.projects.setProjectTrusted('p1', false), refused: 'is not trusted, so starting agents is refused' },
    'an untrusted project, auto': { set: () => (store.projects.setProjectTrusted('p1', false), asAuto()), refused: 'is not trusted, so starting agents is refused' },
    'its project no longer registered': { set: () => meta.set(caller.id, { ...caller, projectId: 'p-gone' }), refused: START_TEXTS.startProjectGone(false) },
  }
  const PATHS: Record<string, (set: () => void) => ReturnType<typeof start>> = {
    'a start': async (set) => (set(), start(agents())),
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
