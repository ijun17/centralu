import { describe, expect, it } from 'vitest'
import { initialSession, type SessionSummary } from '@cc/core'
import { projectLabelOf } from './names.js'
import { computeInbox } from './inbox.js'
import { busyHere, currentStop, sessionFolderOf, sessionSinceDrawn, sidebarSessionsOf, tintedProjectOf, toolMeta } from './selectors.js'
import { evidenceProjectOf, openProjectOf } from './screens.js'

describe('openProjectOf (#1416)', () => {
  it('tints the project that holds a child started on another machine, not its parent’s', () => {
    const parent = { id: 'h1', projectId: 'p-hub', askedBy: null, machine: null } as unknown as SessionSummary
    const child = { id: 'm1.c1', projectId: 'm1.p-app', askedBy: 'h1', machine: 'm1' } as unknown as SessionSummary
    const state = {
      view: 'focus' as const,
      focusedSessionId: 'm1.c1',
      focusedProjectId: 'm1.p-app',
      focusedApp: null,
      projects: { 'p-hub': {}, 'm1.p-app': {} },
      sessions: { h1: parent, 'm1.c1': child },
    }
    expect(openProjectOf(state as never)).toBe('m1.p-app')
    expect(tintedProjectOf(state as never)).toBe('m1.p-app')
  })
})

describe('a place in the sidebar (#2677)', () => {
  const starter = { id: 'h1', projectId: 'p-hub', askedBy: null, machine: null } as unknown as SessionSummary
  const kid = { id: 'm1.c1', projectId: 'm1.pl', askedBy: 'h1', machine: 'm1' } as unknown as SessionSummary
  const other = { id: 'h2', projectId: 'p-other', askedBy: null, machine: null } as unknown as SessionSummary
  const place = { machine: 'm1', placeOf: { hubId: 'hub', projectId: 'p-hub' } }
  const state = (projects: Record<string, object>) =>
    ({ view: 'focus', focusedSessionId: 'm1.c1', focusedProjectId: null, focusedApp: null, projects, sessions: { h1: starter, 'm1.c1': kid, h2: other } }) as never

  it('lists its sessions in the project it was made of, which is tinted while one is open', () => {
    const s = state({ 'p-hub': {}, 'p-other': {}, 'm1.pl': place })
    expect(sidebarSessionsOf(s, 'p-hub').map((x) => x.id)).toEqual(['h1', 'm1.c1'])
    expect(sidebarSessionsOf(s, 'm1.pl')).toEqual([])
    expect(tintedProjectOf(s)).toBe('p-hub')
  })

  it('lists them in the block its places share once that project is gone, never in one of its own (#2920)', () => {
    const s = state({ 'p-other': {}, 'm1.pl': place })
    expect(sidebarSessionsOf(s, 'm1.pl')).toEqual([])
    expect(sidebarSessionsOf(s, 'places:m1:hub:p-hub').map((x) => x.id)).toEqual(['m1.c1'])
    expect(tintedProjectOf(s)).toBe('places:m1:hub:p-hub')
  })
})

describe('evidenceProjectOf', () => {
  const sessions = {
    s1: { id: 's1', projectId: 'p1' },
    orch: { id: 'orch', projectId: null },
  } as never

  it("is a focused session's own project, not the project looked at last", () => {
    expect(evidenceProjectOf({ focusedSessionId: 's1', focusedProjectId: 'p2', sessions, externalApps: [] })).toBe('p1')
  })

  it('is no project for a focused session without one, even with a project looked at last', () => {
    expect(evidenceProjectOf({ focusedSessionId: 'orch', focusedProjectId: 'p2', sessions, externalApps: [] })).toBe(null)
  })

  it('is the project looked at last while no session is focused', () => {
    expect(evidenceProjectOf({ focusedSessionId: null, focusedProjectId: 'p2', sessions, externalApps: [] })).toBe('p2')
  })

  it("is no project for a root mini app's project, with or without one of its sessions focused (#2880)", () => {
    const externalApps = [{ projectId: 'p1', appId: 'board', root: true }, { projectId: 'p2', appId: 'notes' }] as never
    expect(evidenceProjectOf({ focusedSessionId: 's1', focusedProjectId: 'p2', sessions, externalApps })).toBe(null)
    expect(evidenceProjectOf({ focusedSessionId: null, focusedProjectId: 'p1', sessions, externalApps })).toBe(null)
    expect(evidenceProjectOf({ focusedSessionId: null, focusedProjectId: 'p2', sessions, externalApps })).toBe('p2')
  })
})

describe('projectLabelOf', () => {
  const projects = { p1: { name: 'alpha' } }

  it('is the project name', () => {
    expect(projectLabelOf(projects, 'p1')).toBe('alpha')
  })

  it('names the Assistant, which has no project', () => {
    expect(projectLabelOf(projects, null)).toBe('Assistant')
  })

  it('says nothing for a project the list does not hold yet', () => {
    expect(projectLabelOf(projects, 'gone')).toBe('')
  })
})

describe('sessionFolderOf (#1209)', () => {
  const projects = { p1: { path: '/repo' } } as never
  const sessions = {
    plain: { id: 'plain', projectId: 'p1', worktree: null },
    wt: { id: 'wt', projectId: 'p1', worktree: { path: '/wt/s1', branch: 'centralu/s1' } },
    orch: { id: 'orch', projectId: null, worktree: null },
    helper: { id: 'helper', projectId: 'p1', worktree: null, folder: '/wt/s1' },
  } as never

  it('is the folder the host says the session works in', () => {
    expect(sessionFolderOf({ sessions, projects }, 'helper')).toBe('/wt/s1')
  })

  it("is a worktree session's worktree, and the project's folder for a session without one", () => {
    expect(sessionFolderOf({ sessions, projects }, 'wt')).toBe('/wt/s1')
    expect(sessionFolderOf({ sessions, projects }, 'plain')).toBe('/repo')
  })

  it('is null for a session with no project, and for one not in the list', () => {
    expect(sessionFolderOf({ sessions, projects }, 'orch')).toBeNull()
    expect(sessionFolderOf({ sessions, projects }, 'gone')).toBeNull()
  })
})

describe('computeInbox: a question', () => {
  const q = (state: SessionSummary['state'], over: Partial<SessionSummary> = {}) =>
    ({ id: 'q', projectId: 'p', name: 'api', state, waitingSince: null, lastSeq: 3, pendingQuestions: [{}], interruption: null, ...over }) as unknown as SessionSummary
  const list = (s: SessionSummary) => computeInbox({ sessions: { [s.id]: s }, mcpProposals: [], skillProposals: [], appArrivals: [] } as never, 0)

  it('is listed whatever state holds it, and keeps that state', () => {
    for (const state of ['working', 'waiting_input', 'waiting_approval'] as const) expect(list(q(state))).toMatchObject([{ id: 'q', state }])
  })
})

describe("a session's tool on screen", () => {
  const claude = { name: 'claude', label: 'Claude Code', mark: 'C', install: 'npm i', login: 'claude login' }
  it('is the host\'s descriptor for a tool it runs, and the stored id with the mark ? for one it does not', () => {
    expect(toolMeta([claude], 'claude')).toBe(claude)
    expect(toolMeta([claude], 'gone')).toEqual({ name: 'gone', label: 'gone', mark: '?', install: '', login: '' })
  })
})

describe('busyHere: the sessions a quit of this computer would stop (#2953)', () => {
  const s = (over: Partial<SessionSummary>) => ({ state: 'idle', live: true, pendingApproval: null, pendingQuestions: [], backgroundTasks: [], ...over }) as unknown as SessionSummary
  const count = (...list: SessionSummary[]) => busyHere({ sessions: Object.fromEntries(list.map((x, i) => [`s${i}`, x])), resuming: { waking: true } })
  const task = { id: 't', kind: 'shell' as const, description: 'dev', status: 'running' as const }

  it('counts a turn, a card and background work of a session with a process', () => {
    expect(count(s({ state: 'working' }), s({ state: 'waiting_approval' }), s({ backgroundTasks: [task] }), s({ pendingQuestions: [{ requestId: 'q', questions: [] }] }), s({}))).toBe(4)
  })

  it('counts a sleeping session a message is waking, before its process is up', () => {
    expect(count(s({ id: 'waking', state: 'working', live: false }), s({ id: 'waking', live: false }))).toBe(1)
  })

  it('leaves out a sleeping session that holds a card, and other computers', () => {
    expect(count(s({ state: 'waiting_approval', live: false }), s({ state: 'working', machine: 'm1' }), s({ state: 'working', unreachable: true }))).toBe(0)
  })
})

describe('currentStop (#3033)', () => {
  it('is the stop of the turn that runs, never one pressed in an earlier turn', () => {
    const stop = { turn: 1_000 }
    expect(currentStop({ stopping: { s1: stop }, workingSince: { s1: 1_000 } }, 's1')).toBe(stop)
    expect(currentStop({ stopping: { s1: stop }, workingSince: { s1: 1_500 } }, 's1')).toBeUndefined()
  })
})

it.each<[string, object, boolean]>([
  ['its last number', { lastSeq: 9 }, true],
  ['how full its context is', { context: { used: 5, window: 10, exactness: 'exact' } }, true],
  ['its name', { name: 'renamed' }, false],
  ['a field it did not have', { addedLater: 1 }, false],
])('a pane is drawn again unless only what it does not show changed: %s', (_, change, kept) => {
  const before = initialSession({ id: 's1', projectId: 'p1', name: 's1', tool: 'claude' })
  const after = { ...before, ...change }
  for (const [from, to] of [[before, after], [after, before]] as const) {
    const read = sessionSinceDrawn('s1')
    const drawn = read({ sessions: { s1: from } })
    expect(read({ sessions: { s1: to } }) === drawn).toBe(kept)
  }
})
