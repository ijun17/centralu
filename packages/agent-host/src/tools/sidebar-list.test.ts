import { describe, expect, it } from 'vitest'
import { listedSession, sessionLabel, type ListedSession, type ProjectRow } from '../kernel/session-ref.js'
import { LINES_PER_PROJECT, LIST_LINES, headingProject, likeHeadings, sidebarList } from './sidebar-list.js'
import { sinceOf } from './since.js'

const project = (n: number): ProjectRow => ({ id: `${n}`.padStart(8, '0') + '-0000-4000-8000-000000000000', name: `project-${n}`, machine: null, machineId: null, trusted: true })
const session = (p: ProjectRow, n: number, o: Partial<ListedSession> = {}): ListedSession => ({
  id: `${p.id.slice(0, 4)}${`${n}`.padStart(4, '0')}-0000-4000-8000-000000000000`,
  name: `s${n}`,
  project: p.id,
  state: 'resting',
  isAssistant: false,
  startedBy: null,
  parent: null,
  lastActive: n,
  starred: false,
  ...o,
})

describe('sidebarList', () => {
  it('folds one project’s sessions past its share into a count with the call that lists them all', () => {
    const p = project(1)
    const q = project(2)
    const lines = sidebarList([p, q], [...Array.from({ length: 20 }, (_, i) => session(p, i)), session(q, 1)], {}, p.id)
    expect(lines.filter((l) => l.startsWith('    ') || l.startsWith('  "'))).toHaveLength(LINES_PER_PROJECT + 1)
    expect(lines).toContain(`  +${20 - LINES_PER_PROJECT} more resting: find {project: "project-1"}`)
  })

  it('puts starred, then working, then recent first, and keeps a tree whole', () => {
    const p = project(1)
    const parent = session(p, 1, { lastActive: 1 })
    const lines = sidebarList(
      [p],
      [session(p, 2, { lastActive: 9 }), session(p, 3, { state: 'working', lastActive: 2 }), session(p, 4, { starred: true, lastActive: 0 }), parent, session(p, 5, { parent: parent.id, lastActive: 99 })],
      {},
      p.id,
    )
    expect(lines.slice(1).map((l) => l.trim().split(' ')[0] === '★' ? l.trim().split(' ')[1] : l.trim().split(' ')[0])).toEqual(['"s4"', '"s3"', '"s2"', '"s1"', '"s5"'])
    expect(lines[5]).toMatch(/^ {4}"s5"/)
  })

  it('stays within its lines however many projects there are, folding the rest into one line', () => {
    const ps = Array.from({ length: 30 }, (_, i) => project(i + 1))
    const lines = sidebarList(ps, ps.flatMap((p) => [session(p, 1), session(p, 2)]), {}, null)
    expect(lines.length).toBeLessThanOrEqual(LIST_LINES - 1)
    expect(lines.at(-1)).toMatch(/^\+\d+ more projects: find \{words: "…"\}$/)
  })

  it('says a project with no session has none, and one project alone may fill the list', () => {
    const p = project(1)
    expect(sidebarList([p], [], {}, p.id)).toEqual([`project-1 (p_00000001) · this machine · trusted · no sessions`])
    const lines = sidebarList([p], Array.from({ length: 100 }, (_, i) => session(p, i)), { project: 'project-1' }, null)
    expect(lines.length).toBeLessThanOrEqual(LIST_LINES - 1)
    expect(lines.at(-1)).toMatch(/^ {2}\+\d+ older: add words or since$/)
  })

  it('reads since as minutes, hours, days or a date', () => {
    expect(sinceOf('30m', 10_000_000)).toBe(10_000_000 - 1_800_000)
    expect(sinceOf('2h', 10_000_000)).toBe(10_000_000 - 7_200_000)
    expect(sinceOf('2026-12-01', 0)).toBe(Date.parse('2026-12-01'))
    expect(sinceOf('soon', 0)).toBeNull()
    expect(sinceOf('  ', 0)).toBeUndefined()
  })
})

describe("a linked machine's sessions", () => {
  it('stand under the heading that names their machine, a worktree session under its holder, a child this computer started at the top', () => {
    const home: ProjectRow = { id: 'hp', name: 'home', machine: null, machineId: null, trusted: true }
    const starter = listedSession({ id: 'h1', name: 'starter', project: 'hp', state: 'idle', isAssistant: false, startedBy: null }, null, () => false, 0)
    const there = [
      { id: 'm1.lead', startedBy: null, parentSessionId: null },
      { id: 'm1.wt', startedBy: 'm1.other', parentSessionId: 'm1.lead' },
      { id: 'm1.other', startedBy: null, parentSessionId: null },
      { id: 'm1.kid', startedBy: 'h1', parentSessionId: null },
    ]
    const ids = new Set(there.map((s) => s.id))
    const listed = there.map((s) =>
      listedSession({ id: s.id, name: s.id.slice(3), project: 'p1', state: 'idle', machine: 'Box', isAssistant: false, startedBy: s.startedBy }, s.parentSessionId, (id) => ids.has(id), 0),
    )
    const lines = sidebarList([home], [starter, ...listed], {}, 'hp')
    const label = (id: string) => sessionLabel({ id, name: id.slice(3) })
    expect(lines).toEqual([
      'home (p_hp) · this machine · trusted',
      `  ${sessionLabel(starter)} · idle`,
      'p1 · Box',
      `  ${label('m1.lead')} · idle`,
      `    ${label('m1.wt')} · idle`,
      `  ${label('m1.other')} · idle`,
      `  ${label('m1.kid')} · idle`,
    ])
  })
})

describe('a place (#2677)', () => {
  const app: ProjectRow = { id: 'hp', name: 'app', machine: null, machineId: null, trusted: true }
  const place: ProjectRow = { id: 'm1.pl', name: 'app', machine: 'Box', machineId: 'm1', trusted: true, placeOf: 'hp' }
  const starter = listedSession({ id: 'h1', name: 'starter', project: 'hp', state: 'idle', isAssistant: false, startedBy: null }, null, () => false, 0)
  const kid = listedSession({ id: 'm1.kid', name: 'kid', project: 'm1.pl', state: 'idle', machine: 'Box', isAssistant: false, startedBy: 'h1' }, null, () => false, 0)

  it('is listed in the project it was made of, under the session that started it, naming its machine', () => {
    expect(sidebarList([app, place], [starter, kid], {}, 'hp')).toEqual([
      'app (p_hp) · this machine · trusted',
      `  ${sessionLabel(starter)} · idle`,
      `    ${sessionLabel(kid)} · idle · on Box`,
    ])
    expect(headingProject([app, place], 'app')).toBe(app)
    expect(sidebarList([place], [kid], {}, null)).toEqual(['app (p_pl) · Box · trusted', `  ${sessionLabel(kid)} · idle`])
    expect(headingProject([place], 'app')).toBe(place)
  })

  it('is not the project a name like it stands for, listed before that project (#2825)', () => {
    const own: ProjectRow = { id: 'm1.app', name: 'app', machine: 'Box', machineId: 'm1', trusted: true }
    expect(likeHeadings([app, place, own], ['Box/app'])).toEqual(['app (p_app) · Box · trusted'])
  })

  it('on the machine that holds them, the places of one project are listed under one heading, never one each (#2920)', () => {
    const one: ProjectRow = { id: 'pl1', name: 'app', machine: null, machineId: null, trusted: true, placeOf: 'hp' }
    const two: ProjectRow = { ...one, id: 'pl2' }
    const web: ProjectRow = { ...one, id: 'pl3', name: 'web', placeOf: 'hw' }
    const a = listedSession({ id: 'a', name: 'a', project: 'pl1', state: 'idle', isAssistant: false, startedBy: null }, null, () => false, 2)
    const b = listedSession({ id: 'b', name: 'b', project: 'pl2', state: 'idle', isAssistant: false, startedBy: null }, null, () => false, 1)
    expect(sidebarList([one, two, web], [a, b], {}, null)).toEqual([
      'app (p_pl1) · this machine · trusted',
      `  ${sessionLabel(a)} · idle`,
      `  ${sessionLabel(b)} · idle`,
      'web (p_pl3) · this machine · trusted · no sessions',
    ])
    expect(headingProject([one, two], 'app')).toBe(one)
  })
})
