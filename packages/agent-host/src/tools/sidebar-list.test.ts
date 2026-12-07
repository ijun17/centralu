import { describe, expect, it } from 'vitest'
import type { ListedSession, ProjectRow } from '../kernel/session-ref.js'
import { LINES_PER_PROJECT, LIST_LINES, sidebarList } from './sidebar-list.js'
import { sinceOf } from './since.js'

/** How `sessions find` folds what does not fit (docs/agent-host/tool-profiles.md "Finding sessions"): never a silent cut */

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
