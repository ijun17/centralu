import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionLiveDefaults, sidebarParentOf, type SessionInfo } from '@cc/protocol'
import type { LinkedProject, LinkedSessions } from '../../kernel/linked-sessions.js'
import type { RecallHit } from '../../kernel/linked-sessions.js'
import type { AcrossFact } from '../../kernel/across-fact.js'
import { Store } from '../../dev-services/store.js'
import { localSessions, type LocalPortsHost } from '../local-ports.js'
import type { ActOutcome, SessionsImpl } from '../ports.js'
import { remoteSessions } from './remote-sessions.js'
import { Qualifier } from '../../links/qualifier.js'
import { modulesOver } from '../other-modules.test-helpers.js'

/**
 * One suite for the sessions port's two implementations (design §10 "포트마다 시험 묶음 하나를 로컬·원격 구현에 두 번"): this computer's over
 * the sessions' parts, the linked machines' over a fake link. Each world holds the same sessions: `worker`, readable and working; the
 * Assistant, which no one reads; `kept`, whose archive is refused where it lives. What each refusal says is the implementation's own
 * (session-reads.ts's text; a machine's failure as the fact the tools word, with its cause): the suite pins that it is passed on as it is
 */

type World = {
  impl: SessionsImpl
  /** The ids of `worker`, the Assistant and `kept` in this world */
  ids: { worker: string; assistant: string; kept: string }
  stopped: () => string[]
  archived: () => string[]
  /** What the archive of `kept` answers here */
  keptRefused: ActOutcome
}

const HIT = (sessionId: string): RecallHit => ({ sessionId, session: 'worker', project: 'shop', snippet: 'the plan', seq: 3 })
const LINES = ['{"role":"user","text":"the plan"}']

let store: Store
beforeEach(() => {
  store = new Store()
  store.projects.addProject({ id: 'p1', path: '/shop', name: 'shop', trusted: true })
})
afterEach(() => store.close())

function localWorld(): World {
  const row = (id: string, more: Partial<SessionInfo> = {}) =>
    ({ id, name: id === 'w' ? 'worker' : id, projectId: 'p1', kind: 'worker', tool: 'claude', state: 'working', permissionPreset: 'ask', ...sessionLiveDefaults(), ...more }) as unknown as SessionInfo
  const meta = new Map([['w', row('w')], ['a', row('a', { kind: 'assistant', projectId: null })], ['k', row('k', { state: 'idle' })]])
  const stopped: string[] = []
  const archived: string[] = []
  const host = {
    meta,
    store,
    sessionReads: () => ({
      readSession: async (id: string) => (id === 'w' ? { ok: true, state: 'working', lines: LINES } : { ok: false, error: `Not a session you can read: ${id}` }),
      recall: async () => ({ hits: [HIT('w')] }),
    }),
    archive: async (_caller: string, id: string) => (id === 'k' ? { state: 'refused', text: 'kept: refused where it lives' } : (archived.push(id), { state: 'done' })),
    interrupt: (id: string) => void stopped.push(id),
  } as unknown as LocalPortsHost
  return { impl: localSessions(host, modulesOver({ mail: { view: { addressOf: () => undefined } } })), ids: { worker: 'w', assistant: 'a', kept: 'k' }, stopped: () => stopped, archived: () => archived, keptRefused: { state: 'refused', text: 'kept: refused where it lives' } }
}

/** The machine's failure to archive `kept`: a fact with its cause */
const KEPT: AcrossFact = { fact: 'failed', computer: 'Box', cause: 'kept: refused where it lives' }

function remoteWorld(): World {
  const stopped: string[] = []
  const archived: string[] = []
  const mirrored = [
    { id: 'm1.w', name: 'worker', project: 'p1', state: 'working', machine: 'Box', isAssistant: false, startedBy: null, parentSessionId: null },
    { id: 'm1.a', name: 'Assistant', project: null, state: 'idle', machine: 'Box', isAssistant: true, startedBy: null, parentSessionId: null },
    { id: 'm1.k', name: 'kept', project: 'p1', state: 'idle', machine: 'Box', isAssistant: false, startedBy: null, parentSessionId: null },
  ]
  // Typed by the members it fakes, so a change of their answers fails here rather than passing an old shape through
  const reader: Pick<LinkedSessions, 'mirrored' | 'readerFacts' | 'read' | 'recall' | 'interrupt' | 'deleteSession' | 'projects'> = {
    mirrored: () => mirrored,
    // The hub holds no reader facts for a machine's Assistant: no one reads it
    readerFacts: (id: string) => (id === 'm1.a' ? null : { trusted: true }),
    read: async () => ({ ok: true, state: 'working', lines: LINES }),
    recall: async () => ({ hits: [[HIT('m1.w'), HIT('m1.a')]], notSearched: [] }),
    interrupt: async (id: string) => (stopped.push(id), { ok: true }),
    deleteSession: async (id: string) => (id === 'm1.k' ? { ok: false, said: KEPT } : (archived.push(id), { ok: true })),
    projects: async () => ({ projects: [{ id: 'm1.p1', name: 'shop', path: '/shop', defaultTool: null, machine: 'Box', machineId: 'm1', trusted: true }], away: [], machines: [] }),
  }
  const forgotten = vi.fn()
  const impl = remoteSessions({
    reader: () => reader as LinkedSessions,
    remote: () => ({ start: vi.fn(), archived: forgotten, of: () => undefined }),
    sessionTexts: { notReadable: (id) => `Not a session you can read: ${id}`, notTrusted: ' (not trusted)' },
    noLinks: 'no links',
    address: () => undefined,
    emit: () => {},
  })
  return { impl, ids: { worker: 'm1.w', assistant: 'm1.a', kept: 'm1.k' }, stopped: () => stopped, archived: () => archived, keptRefused: { state: 'refused', said: KEPT } }
}

describe.each([
  ['this computer', localWorld],
  ['a linked machine', remoteWorld],
])('the sessions port on %s', (_where, world) => {
  it('reads a session it may read, and refuses the Assistant', async () => {
    const { impl, ids } = world()
    expect(await impl.read('caller', ids.worker, {})).toMatchObject({ ok: true, lines: LINES })
    expect(await impl.read('caller', ids.assistant, {})).toEqual({ ok: false, error: `Not a session you can read: ${ids.assistant}` })
  })

  it('stops a session and names it', async () => {
    const { impl, ids, stopped } = world()
    expect(await impl.stop('caller', ids.worker)).toEqual({ state: 'done', session: { id: ids.worker, name: 'worker' } })
    expect(stopped()).toEqual([ids.worker])
  })

  it('archives a session and names it; a refusal where it lives is answered as it is', async () => {
    const { impl, ids, archived, keptRefused } = world()
    expect(await impl.archive('caller', ids.worker)).toEqual({ state: 'done', session: { id: ids.worker, name: 'worker' } })
    expect(await impl.archive('caller', ids.kept)).toEqual(keptRefused)
    expect(archived()).toEqual([ids.worker])
  })

  it("finds past words in the sessions it may read, in its own rank, never the Assistant's", async () => {
    const { impl, ids } = world()
    expect((await impl.recall('caller', 'plan')).lists).toEqual([[HIT(ids.worker)]])
  })

  it('lists its sessions and their projects as the sidebar does', async () => {
    const { impl, ids } = world()
    const { projects, sessions } = await impl.sidebar()
    expect(projects.map((p) => p.name)).toEqual(['shop'])
    expect(sessions.map((s) => s.id)).toEqual([ids.worker, ids.assistant, ids.kept])
  })
})

describe("the linked machines' sessions, past what the port holds in common", () => {
  const remote = (o: { trusted?: boolean; record?: { callerId: string }; projects?: LinkedProject[] } = {}) => {
    const forgotten: string[] = []
    // Typed by the members it fakes, so a change to one of them breaks the build here
    const reader: Pick<LinkedSessions, 'mirrored' | 'readerFacts' | 'read' | 'recall' | 'deleteSession' | 'projects'> = {
      mirrored: () => [{ id: 'm1.c', name: 'child', project: 'p1', state: 'idle', machine: 'Box', isAssistant: false, startedBy: null, parentSessionId: null, starred: true, lastActive: 42 }],
      projects: async () => ({ projects: o.projects ?? [], away: [], machines: [] }),
      // The hub holds reader facts only for what the machine's mirror shows
      readerFacts: (id) => (id === 'm1.c' ? { trusted: o.trusted ?? true } : null),
      read: async () => ({ ok: true, state: 'idle', lines: LINES }),
      recall: async () => ({ hits: [[HIT('m1.c')]], notSearched: [{ fact: 'away', computer: 'Desk' }] }),
      deleteSession: async () => ({ ok: true }),
    }
    const impl = remoteSessions({
      reader: () => reader as LinkedSessions,
      remote: () => ({ start: vi.fn(), archived: (id) => void forgotten.push(id), of: () => (o.record ? { ...o.record, sessionId: 'm1.c', machineId: 'm1', machine: 'Box', name: 'child', tool: 'claude', project: 'shop', startedAt: 1 } : undefined) }),
      sessionTexts: { notReadable: (id) => `Not a session you can read: ${id}`, notTrusted: ' (not trusted)' },
      noLinks: 'no links',
      address: () => undefined,
      emit: () => {},
    })
    return { impl, forgotten }
  }

  it("marks what a session of a project its machine does not trust says, and names the machines it could not search", async () => {
    const { impl } = remote({ trusted: false })
    expect(await impl.read('caller', 'm1.c', {})).toMatchObject({ ok: true, untrusted: true })
    expect(await impl.recall('caller', 'plan')).toEqual({ lists: [[{ ...HIT('m1.c'), project: 'shop (not trusted)' }]], notSearched: [{ fact: 'away', computer: 'Desk' }] })
  })

  it('lists a place with the project here it was made of, and any other project with none (#2677)', async () => {
    const at = { path: '/w/app', defaultTool: null, machine: 'Box', machineId: 'm1', trusted: true }
    const { impl } = remote({ projects: [{ ...at, id: 'm1.pl', name: 'app', placeOf: 'hp' }, { ...at, id: 'm1.own', name: 'own' }] })
    expect((await impl.sidebar()).projects).toEqual([
      { id: 'm1.pl', name: 'app', machine: 'Box', machineId: 'm1', trusted: true, placeOf: 'hp' },
      { id: 'm1.own', name: 'own', machine: 'Box', machineId: 'm1', trusted: true },
    ])
  })

  it("lists a machine's session with its star and the last activity its mirror row keeps, so find orders it as this computer's (W24)", async () => {
    const { impl } = remote()
    expect((await impl.sidebar()).sessions).toMatchObject([{ id: 'm1.c', starred: true, lastActive: 42 }])
  })

  it('reads a session archived there, which left the mirror, as the machine answers it, marked as of a project not known to be trusted (design §3)', async () => {
    const { impl } = remote()
    expect(await impl.read('caller', 'm1.archived', {})).toEqual({ ok: true, state: 'idle', lines: LINES, untrusted: true })
  })

  it("names the session here that started a child there as its parent, and forgets the hub's record of a child it archived", async () => {
    const { impl, forgotten } = remote({ record: { callerId: 'h1' } })
    expect(impl.rows()).toMatchObject([{ id: 'm1.c', startedBy: 'h1' }])
    await impl.archive('h1', 'm1.c')
    expect(forgotten).toEqual(['m1.c'])
  })

  it('says no machine is linked when none is', async () => {
    const impl = remoteSessions({ reader: () => null, remote: () => ({ start: vi.fn(), archived: vi.fn(), of: () => undefined }), sessionTexts: { notReadable: (id) => id, notTrusted: '' }, noLinks: 'no links', address: () => undefined, emit: () => {} })
    expect(await impl.stop('h1', 'm1.c')).toEqual({ state: 'refused', text: 'no links' })
    expect(await impl.archive('h1', 'm1.c')).toEqual({ state: 'refused', text: 'no links' })
  })

  // #2677: a start in a project here makes a new place there, which is a new worktree whether or not the start asked for one
  it("answers a start in a place as one in a new worktree, and one in a linked project named as it asked", async () => {
    const started = { ok: true as const, state: 'working' as const, sessionId: 'm1.c', sessionName: 'child', tool: 'claude', taskMail: 'hub.m_1' }
    const impl = remoteSessions({ reader: () => null, remote: () => ({ start: async () => started, archived: vi.fn(), of: () => undefined }), sessionTexts: { notReadable: (id) => id, notTrusted: '' }, noLinks: 'no links', address: () => undefined, emit: () => {} })
    const far = { id: 'm1.p9', name: 'far', path: '/far', defaultTool: null, machine: 'Box', machineId: 'm1' }
    expect(await impl.start('h1', { task: 't', machine: 'Box' }, { here: { id: 'p1', name: 'shop' } })).toMatchObject({ project: 'shop', machine: 'Box', worktree: true })
    expect(await impl.start('h1', { task: 't' }, { here: null, there: far })).toMatchObject({ project: 'far', machine: 'Box', worktree: false })
  })
})

/*
 * F4 (R8, B12): the window and `sessions find` draw a linked machine's sessions as one tree, by the window's own parent rule
 * (`sidebarParentOf`): a worktree session under the one that holds it, ahead of the session that started it; a child the
 * hub's session started, and one whose starter was archived there, at the top of their project (the heading that names their
 * machine: sidebar-list.test.ts)
 */
describe("a linked machine's sessions, one tree for the window and the agents", () => {
  // As the machine lists them, in its own ids
  const raw = [
    { id: 'lead', askedBy: null, parentSessionId: null },
    { id: 'other', askedBy: null, parentSessionId: null },
    { id: 'wt', askedBy: 'other', parentSessionId: 'lead' },
    { id: 'kid', askedBy: null, parentSessionId: null },
    { id: 'orphan', askedBy: 'gone', parentSessionId: null },
    // Under its lead by the one who asked it alone, as a child an agent there started
    { id: 'kid2', askedBy: 'lead', parentSessionId: null },
  ]
  // The hub's record of the child its own session h1 started there (`LinkDeps.ownerOf`)
  const startedHere = (id: string) => (id === 'm1.kid' ? 'h1' : undefined)
  const q = new Qualifier('m1', 1, startedHere)
  const reader: Pick<LinkedSessions, 'mirrored' | 'projects'> = {
    // As linked-sessions.ts mirrors them: every id qualified by the machine
    mirrored: () =>
      raw.map((s) => ({
        id: q.id(s.id), name: s.id, project: 'p1', state: 'idle', machine: 'Box', isAssistant: false,
        startedBy: s.askedBy ? q.id(s.askedBy) : null, parentSessionId: s.parentSessionId ? q.id(s.parentSessionId) : null,
      })),
    projects: async () => ({ projects: [], away: [], machines: [] }),
  }
  const impl = remoteSessions({
    reader: () => reader as LinkedSessions,
    remote: () => ({ start: vi.fn(), archived: vi.fn(), of: (id) => { const callerId = startedHere(id); return callerId ? { callerId, sessionId: id, machineId: 'm1', machine: 'Box', name: 'kid', tool: 'claude', project: 'p1', startedAt: 1 } : undefined } }),
    sessionTexts: { notReadable: (id) => id, notTrusted: '' },
    noLinks: 'no links',
    address: () => undefined,
    emit: () => {},
  })

  it('gives each the parent the window gives it from the same list', async () => {
    const window = raw.map((s) => q.session({ ...s, projectId: 'p1' }) as { id: string; parentSessionId: string | null; askedBy?: string | null })
    const listed = new Set(window.map((s) => s.id))
    const theWindows = Object.fromEntries(window.map((s) => [s.id, sidebarParentOf(s, (id) => listed.has(id))]))
    const agents = Object.fromEntries((await impl.sidebar()).sessions.map((s) => [s.id, s.parent]))
    expect(agents).toEqual(theWindows)
    expect(agents).toEqual({ 'm1.lead': null, 'm1.other': null, 'm1.wt': 'm1.lead', 'm1.kid': null, 'm1.orphan': null, 'm1.kid2': 'm1.lead' })
  })

  it("lists each under its project as the hub names it, the window's project id", async () => {
    const window = raw.map((s) => q.session({ ...s, projectId: 'p1' }) as { projectId: string })
    expect(new Set((await impl.sidebar()).sessions.map((s) => s.project))).toEqual(new Set(window.map((s) => s.projectId)))
    expect(window[0]!.projectId).toBe('m1.p1')
  })
})
