import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { START_TEXTS } from '../../tools/start-texts.js'
import { REMOTE_START_TEXTS } from '../../tools/remote-texts.js'
import type { AcrossFact } from '../../kernel/across-fact.js'
import { DEFAULT_UI_PREFERENCES, PRESET_ASKS, asksAbout, sessionLiveDefaults, type PresetAction, type SessionInfo } from '@cc/protocol'
import type { ChildRunResult } from '../port.js'
import type { LinkedSessions } from '../../kernel/linked-sessions.js'
import type { OrchestratedSession } from '../../kernel/linked-sessions.js'
import { Store } from '../../dev-services/store.js'
import type { LinkedMail } from '../../mail/port.js'
import { SLOW } from '../../../../../tooling/test-timing.js'
import { RemoteAgents, type RemoteAgentsHost } from './remote-agents.js'
import type { StartPlace } from '../ports.js'
import { REGISTRY_TEXTS } from '../../tools/project-texts.js'
import type { ProjectRegistryHost } from '../../projects/port.js'
import { registryOver } from '../../projects/projects.test-helpers.js'
import { modulesOver } from '../other-modules.test-helpers.js'

/** The task mail's link dropped */
const DROPPED: AcrossFact = { fact: 'away', computer: 'Box' }

/**
 * A child on a linked machine as the hub keeps it (#1038), over stand-ins for the link and the mailbox: what a start and a send rest on in the
 * caller, what they give the machine, what a wait reads, the list's state words, and a record an older build kept. Its work goes as mail across
 * the link (#1948 step 6); the real link and the real mail on both hosts are in links/linked-children-mail.test.ts.
 */

const CHILD = 'm1.c1'
const caller = { id: 'h1', name: 'Parent', projectId: 'p1', kind: 'worker', tool: 'claude', permissionPreset: 'ask', level: 1, ...sessionLiveDefaults() } as unknown as SessionInfo

/** The machine as the hub's reader sees it: one child, its state there and its background work as relayed */
class Machine {
  state = 'idle'
  /** What a start there made, and what was deleted */
  made = 0
  deleted: string[] = []
  interrupted = 0
  cut: OrchestratedSession['interruption']
  /** Each place a start asked the machine for (#2677), and what the next one answers */
  places: { machineId: string; spec: { project: { id: string; name: string }; git: string; branch: string } }[] = []
  placeAnswer: Awaited<ReturnType<LinkedSessions['makePlace']>> | null = null
  /** Typed by the members it fakes, so a change to one of them breaks the build here */
  reader(): Pick<LinkedSessions, 'read' | 'list' | 'machineLinked' | 'machineNamed' | 'createSession' | 'projects' | 'makePlace' | 'interrupt' | 'deleteSession'> {
    return {
      read: async () => ({ ok: true, state: this.state, lines: [] }),
      list: async () => (this.made || this.listed ? [{ sessionId: CHILD, name: 'Child', project: 'app', state: this.state, tool: 'claude', preview: '', machine: 'Box', ...(this.cut ? { interruption: this.cut } : {}) }] : []),
      machineLinked: () => true,
      machineNamed: (n: string) => (n === 'Box' ? { id: 'm1', name: 'Box' } : n === 'Far' ? { id: 'm2', name: 'Far' } : null),
      createSession: async () => {
        this.made++
        return { ok: true, sessionId: CHILD, name: 'Child' }
      },
      projects: async () => ({ projects: [{ id: 'm1.p', machineId: 'm1', machine: 'Box', name: 'app', path: '/app', defaultTool: null }], away: [], machines: [{ machine: 'Box', machineId: 'm1' }] }),
      makePlace: async (machineId, spec) => {
        this.places.push({ machineId, spec })
        const n = this.places.length
        return this.placeAnswer ?? { ok: true, base: 'main at 1a2b3c4', project: { id: `m1.place${n}`, name: spec.project.name, path: `/w/places/${n}/${spec.project.name}`, defaultTool: null, trusted: true, machine: 'Box', machineId } }
      },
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

/** The mailbox's mail to a child across the link, as `LinkedMail` gives it: each task mail sent */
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
/** What a test puts in place of the sessions' members (its cards, its `auto` boundary) */
let more: Record<string, unknown>
/** This computer's mail across the link: null when its mail is not running */
let linkedMail: ReturnType<typeof mail.api> | null
/** The caller's project's git, as a place's method reads it (`projectRemote`) */
let remote: { isRepo: boolean; origin: string | null }

/** The sessions' `presetAsks` as it is: the caller's preset read against the table, a crossing let through logged */
function presetAsks(id: string, action: PresetAction, risky: boolean, log?: string): boolean {
  const preset = meta.get(id)?.permissionPreset ?? 'ask'
  if (asksAbout(preset, action, risky)) return true
  if (log) console.error(`[permissions] ${preset} session ${id}: ${log} allowed`)
  return false
}

function agents(): RemoteAgents {
  const host = {
    store,
    linkedReader: machine.reader(),
    meta,
    startTexts: START_TEXTS,
    remoteTexts: REMOTE_START_TEXTS,
    registryTexts: REGISTRY_TEXTS,
    presetAsks,
    emit: () => {},
    adapters: new Map(),
    sameModelFor: async () => undefined,
    hostCards: { askHost: async () => 'allow' },
    ...more,
  } as unknown as RemoteAgentsHost
  // The projects' trust gate over this host's store and its `auto` (#2159)
  const registry = registryOver(host as unknown as ProjectRegistryHost, () => ({ atAdoptedFolder: () => false }))
  const ra = new RemoteAgents(
    host,
    modulesOver({
      mail: { view: { linkedMail, notice: (_to: string, text: string) => void told.push(text) } },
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
  return { here: own ? { id: own.id, name: own.name } : null, anywhere: false }
}

/*
 * A start in a linked machine's project (design §6): a session there, never above the caller's preset and `normal` at most on the link, with the
 * task as mail across the link that needs its reply
 */
describe("a start in a linked machine's project", () => {
  const far = { id: 'm1.p9', name: 'far', machine: 'Box', machineId: 'm1', path: '/x', defaultTool: null }
  /** The Assistant's start there, which asks nothing (owner 12-05 B-21) */
  const made = (ra: RemoteAgents, o: Record<string, unknown> = {}) => ra.start('h1', { task: 'go', ...o }, { here: null, there: far, anywhere: true })

  it("sends the task as mail that needs its reply, and names that mail; the caller's preset goes with the request", async () => {
    const ra = agents()
    meta.set('h1', { ...caller, permissionPreset: 'ask' })
    expect(await made(ra)).toMatchObject({ ok: true, state: 'working', sessionId: CHILD, taskMail: 'hub.m_1' })
    expect(mail.sent).toEqual([{ callerId: 'h1', childId: CHILD, text: 'go' }])
  })

  // Re-check RM3: the table alone decides, so a row changed changes the start as a whole
  it('follows PRESET_ASKS.machineStart: an ask row flipped to never starts with no card and keeps its ask child', async () => {
    const asked: unknown[] = []
    more = { hostCards: { askHost: async (_id: string, d: unknown) => (asked.push(d), 'allow') } }
    const rows = PRESET_ASKS.ask as Record<PresetAction, string>
    const row = rows.machineStart
    rows.machineStart = 'never'
    try {
      expect(await start(agents())).toMatchObject({ ok: true, state: 'working', sessionId: CHILD })
      expect(asked).toEqual([])
      expect(machine.deleted).toEqual([])
    } finally {
      rows.machineStart = row
    }
  })

  it("carries an auto caller's auto for that machine's own switch to take, normal at most otherwise", async () => {
    const seen: unknown[] = []
    const reader = machine.reader()
    more = { linkedReader: { ...reader, createSession: async (_p: unknown, o: unknown) => (seen.push(o), { ok: true, sessionId: CHILD, name: 'Child' }) } }
    const ra = agents()
    meta.set('h1', { ...caller, permissionPreset: 'auto' })
    await made(ra)
    meta.set('h1', { ...caller, permissionPreset: 'ask' })
    await made(ra)
    expect(seen).toEqual([
      { tool: 'claude', name: 'go', preset: 'ask', callerPreset: 'auto' },
      { tool: 'claude', name: 'go', preset: 'ask', callerPreset: 'ask' },
    ])
  })

  // §2 item 6: W20 "in Centralu on m1, in a new worktree"
  it('makes it in a new worktree there when asked, on a branch named from its task', async () => {
    const seen: unknown[] = []
    const reader = machine.reader()
    more = { linkedReader: { ...reader, createSession: async (_p: unknown, o: unknown) => (seen.push(o), { ok: true, sessionId: CHILD, name: 'Child' }) } }
    expect(await made(agents(), { worktree: true })).toMatchObject({ ok: true, state: 'working', sessionId: CHILD })
    expect(seen).toEqual([{ tool: 'claude', preset: 'ask', callerPreset: 'ask', worktreeBranch: expect.stringMatching(/^centralu\/go-/) }])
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

  // #2677: no origin makes a linked project a caller's own; only the Assistant starts in another project
  it('is refused with the way to the Assistant for a caller that starts only in its own project, whatever its origin', async () => {
    expect(await start(agents(), { machine: undefined }, { here: { id: 'p1', name: 'p' }, there: far, anywhere: false })).toEqual({ ok: false, error: START_TEXTS.otherProject('far') })
    expect(machine.made).toBe(0)
    expect(machine.places).toEqual([])
  })

  it('is refused when another machine is named: a place is made only of a project of this computer', async () => {
    expect(await start(agents(), { machine: 'Far' }, { here: null, there: far, anywhere: true })).toEqual({ ok: false, error: REMOTE_START_TEXTS.placeOfLinked('far', 'Box') })
    expect(machine.made).toBe(0)
    expect(machine.places).toEqual([])
  })
})

/*
 * A start on a machine in a project of this computer (#2677): a new place there each time, a clone of the project's origin on a new branch,
 * registered there as made from it; the child is made in it and every name it shows is the project's
 */
describe('a place a start makes on a machine', () => {
  it("asks the machine for a new place of the caller's project, then makes the child in it with no worktree of its own", async () => {
    const seen: unknown[] = []
    more = { linkedReader: { ...machine.reader(), createSession: async (p: unknown, o: unknown) => (seen.push([p, o]), { ok: true, sessionId: CHILD, name: 'Child' }) } }
    const ra = agents()
    const r = await start(ra)
    // The origin's user and password stay here (owner 2026-12-12, Q-A): the machine clones with its own sign-in
    expect(machine.places).toEqual([{ machineId: 'm1', spec: { project: { id: 'p1', name: 'p' }, git: 'https://github.com/me/app.git', branch: expect.stringMatching(/^centralu\/task-text-/) } }])
    expect(seen).toEqual([[expect.objectContaining({ id: 'm1.place1', name: 'p' }), { tool: 'claude', name: 'TASK-TEXT', preset: 'ask', callerPreset: 'ask' }]])
    // Named as the project here, in a new worktree; what it holds said by the repository's name, never its address
    const branch = machine.places[0]!.spec.branch
    expect(r).toEqual({ ok: true, text: expect.stringContaining(`in p on Box, in a new worktree, as your child.`) })
    expect(r).toEqual({ ok: true, text: expect.stringContaining(REMOTE_START_TEXTS.placeNote('github.com/me/app', branch, 'main at 1a2b3c4')) })
    expect(JSON.stringify(r)).not.toContain('secret')
    expect(ra.of(CHILD)).toMatchObject({ callerId: 'h1', project: 'p', worktree: branch })
  })

  it('shows the person the project here and the new branch on its card', async () => {
    const asked: unknown[] = []
    more = { hostCards: { askHost: async (_id: string, d: unknown) => (asked.push(d), 'allow') } }
    await start(agents())
    expect(asked).toEqual([expect.objectContaining({ project: { id: 'p1', name: 'p' }, machine: 'Box', worktree: { branch: machine.places[0]!.spec.branch } })])
  })

  // Owner 2026-12-12 (#2677 Q-A): a sign-in in an http(s) address is not sent; ssh's user is how ssh signs in, and goes as it is
  it.each([
    ['an https token as the user', 'https://ghp_TOKEN@github.com/me/app.git', 'https://github.com/me/app.git'],
    ['an http user and password with an @ in it', 'http://me:p@ss@git.example.com:8080/me/app.git', 'http://git.example.com:8080/me/app.git'],
    ['an https address with no sign-in', 'https://github.com/me/app.git', 'https://github.com/me/app.git'],
    ['an scp-style ssh address', 'git@github.com:me/app.git', 'git@github.com:me/app.git'],
    ['an ssh:// address', 'ssh://git@github.com/me/app.git', 'ssh://git@github.com/me/app.git'],
  ])('sends %s as the machine is to clone it', async (_what, origin, sent) => {
    remote = { isRepo: true, origin }
    await start(agents())
    expect(machine.places.map((p) => p.spec.git)).toEqual([sent])
  })

  it('makes a new place for every start, never one made before (owner 2026-12-12)', async () => {
    const ra = agents()
    await start(ra)
    await start(ra)
    expect(machine.places).toHaveLength(2)
    expect(machine.places[0]!.spec.branch).not.toBe(machine.places[1]!.spec.branch)
  })

  it.each([
    ['not a git repository', { isRepo: false, origin: null }, 'not_git'],
    ['no origin', { isRepo: true, origin: null }, 'no_origin'],
    ['a local folder as its origin', { isRepo: true, origin: '/Users/me/app' }, 'local_origin'],
  ] as const)('is refused for a project with %s before anything is asked or made', async (_what, given, why) => {
    const asked: unknown[] = []
    more = { hostCards: { askHost: async (_id: string, d: unknown) => (asked.push(d), 'allow') } }
    remote = given
    expect(await start(agents())).toEqual({ ok: false, error: REMOTE_START_TEXTS.cannotCopy('Box', why) })
    expect(asked).toEqual([])
    expect(machine.places).toEqual([])
    expect(machine.made).toBe(0)
  })

  it.each([
    ['an older machine', { ok: false, older: true } as const, REMOTE_START_TEXTS.older('Box')],
    ['a clone that failed there', { ok: false, said: { fact: 'failed', computer: 'Box', cause: 'There is no repository at the address.' } } as const, REMOTE_START_TEXTS.cloneFailed('Box', 'github.com/me/app', 'There is no repository at the address.')],
    ['a machine that went away', { ok: false, said: DROPPED } as const, REMOTE_START_TEXTS.notStarted('Box', DROPPED)],
  ])('says so for %s, and starts no session', async (_what, answer, said) => {
    machine.placeAnswer = answer
    expect(await start(agents())).toEqual({ ok: false, error: START_TEXTS.told({ notStarted: { task: 'TASK-TEXT', why: said } }) })
    expect(machine.made).toBe(0)
  })

  it('makes no place for an untrusted project: the start is refused as any start in it is', async () => {
    store.projects.setProjectTrusted('p1', false)
    expect(await start(agents())).toMatchObject({ ok: false, error: expect.stringContaining('"p" is not trusted') })
    expect(machine.places).toEqual([])
  })
})

describe('the work a start gives a child on a linked machine (#1948 step 6)', () => {
  it("gives the start's task as it was written, as mail across the link from the caller that needs its reply (design §5, §12: no frame)", async () => {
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
    expect(await start(ra)).toEqual({ ok: false, error: START_TEXTS.told({ notStarted: { task: 'TASK-TEXT', why: REMOTE_START_TEXTS.taskRefused(DROPPED) } }) })
    expect(ra.of(CHILD)).toBeTruthy()
  })
})

/*
 * The project a start with `machine` makes its child in (S3-18, end-S1 pass §2 item 4): a new place of the project placed (#2677), the
 * caller's own when it names none; with none at all, refused. The linked project named, on that machine, is the start in its project
 */
describe('the project a start on a machine goes to', () => {
  it('is a place of another project named, which is gated as its own', async () => {
    store.projects.addProject({ id: 'p2', path: '/p2', name: 'other' })
    expect(await start(agents(), {}, { here: { id: 'p2', name: 'other' }, anywhere: true })).toMatchObject({ ok: false, error: expect.stringContaining('"other" is not trusted') })
    store.projects.setProjectTrusted('p2', true)
    expect(await start(agents(), {}, { here: { id: 'p2', name: 'other' }, anywhere: true })).toMatchObject({ ok: true, text: expect.stringContaining('in other on Box') })
    expect(machine.places.map((p) => p.spec.project)).toEqual([{ id: 'p2', name: 'other' }])
  })

  it('is refused for a caller with no project that names none, as the Assistant (owner question, S3-18)', async () => {
    meta.set('h1', { ...caller, projectId: null, kind: 'assistant' })
    expect(await start(agents())).toEqual({ ok: false, error: REMOTE_START_TEXTS.machineNeedsProject })
    expect(machine.made).toBe(0)
  })

  it("is the Assistant's too once it names a project", async () => {
    meta.set('h1', { ...caller, projectId: null, kind: 'assistant' })
    expect(await start(agents(), {}, { here: { id: 'p1', name: 'p' }, anywhere: true })).toMatchObject({ ok: true, text: expect.stringContaining('in p on Box') })
  })

  it('is the linked project named when it is on that machine, made there for the Assistant with no place made', async () => {
    const far = { id: 'm1.p9', name: 'far', machine: 'Box', machineId: 'm1', path: '/x', defaultTool: null }
    expect(await start(agents(), {}, { here: null, there: far, anywhere: true })).toMatchObject({ ok: true, state: 'working', sessionId: CHILD })
    expect(machine.places).toEqual([])
  })
})

/*
 * A build before #1948 step 6 kept what it owed the caller of the child's turn in the record (`owed`), with its own reading of whose each turn
 * there was. That report path is gone: the caller is told once where the child stands, and the old fields go
 */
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

/*
 * What a start and a send on a linked machine rest on in the caller (#1038, #2159): the checks of a local start, read again after the card
 * and before each send. An `auto` caller in an untrusted project is refused as any other (#2643)
 */
describe('what a start on a linked machine rests on in the caller', () => {
  const asAuto = () => meta.set(caller.id, { ...caller, permissionPreset: 'auto' })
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

  // Who may start in which project (RV13): each condition, on each path that reads it, refused or let through
  const CONDITIONS: Record<string, { set: () => void; refused: string | null }> = {
    'a trusted project, ask': { set: () => {}, refused: null },
    'an untrusted project, ask': { set: () => store.projects.setProjectTrusted('p1', false), refused: 'is not trusted, so starting agents is refused' },
    'an untrusted project, auto': { set: () => (store.projects.setProjectTrusted('p1', false), asAuto()), refused: 'is not trusted, so starting agents is refused' },
    'its project no longer registered': { set: () => meta.set(caller.id, { ...caller, projectId: 'p-gone' }), refused: 'starts in a project there' },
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
