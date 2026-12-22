import { describe, expect, it } from 'vitest'
import type { SessionSummary } from '@cc/core'
import { appSessionsNeedAttention, groupProjectAppSessions, orderAsTree, treeRows, type TreeRow } from './tree.js'
import { sessionFromInfo } from '../../store/sessionList.js'
import { sessionInfo } from '../../store/store.test-helpers.js'

const s = (id: string, over: Partial<SessionSummary> = {}) => ({ id, parentSessionId: null, askedBy: null, ...over }) as SessionSummary
const shape = (list: SessionSummary[]) => orderAsTree(list).map(({ s, depth }) => `${'  '.repeat(depth)}${s.id}`)

describe('orderAsTree', () => {
  it('nests every start_agent child under its parent, in its folder or a worktree, in list order', () => {
    expect(
      shape([
        s('parent'),
        s('other'),
        s('same-folder', { askedBy: 'parent' }),
        s('worktree', { askedBy: 'parent', parentSessionId: 'parent' }),
        s('mine-too', { askedBy: 'other' }),
      ]),
    ).toEqual(['parent', '  same-folder', '  worktree', 'other', '  mine-too'])
  })

  it('puts the person\'s starred sessions on top, each with its children, the rest after in list order (#2633)', () => {
    expect(shape([s('a'), s('b', { starred: true }), s('c'), s('b-child', { askedBy: 'b' }), s('d', { starred: true })])).toEqual(['b', '  b-child', 'd', 'a', 'c'])
  })

  it('a stored forkedFrom no longer places a session: an old fork stands under the session that asked for it', () => {
    const rows = [
      sessionInfo('busy'),
      sessionInfo('asker'),
      sessionInfo('fork', { askedBy: 'asker', forkedFrom: 'busy' }),
      sessionInfo('worktree-fork', { askedBy: 'asker', parentSessionId: 'asker', forkedFrom: 'busy' }),
    ].map((f) => sessionFromInfo(f))
    expect(shape(rows)).toEqual(['busy', 'asker', '  fork', '  worktree-fork'])
  })

  it('keeps a former manager\'s worktree sessions under it, by parentSessionId', () => {
    expect(shape([s('mgr'), s('wt', { parentSessionId: 'mgr' })])).toEqual(['mgr', '  wt'])
  })

  it('leaves at the top level a session asked by another project and one whose parent is gone', () => {
    expect(
      shape([
        s('asked', { askedBy: 'a-session-of-another-project' }),
        s('orphan', { askedBy: 'deleted' }),
        s('root'),
        s('child', { askedBy: 'root' }),
      ]),
    ).toEqual(['asked', 'orphan', 'root', '  child'])
  })

  it('leaves at the top level a child whose asker is on another machine, with its own children under it', () => {
    expect(
      shape([
        s('m1.child', { askedBy: 'hub-parent' }),
        s('m1.grandchild', { askedBy: 'm1.child' }),
        s('m1.other'),
      ]),
    ).toEqual(['m1.child', '  m1.grandchild', 'm1.other'])
  })

  it('hangs a child\'s own children one step further in, not at the top level beside their grandparent (#862)', () => {
    expect(
      shape([
        s('orchestrator'),
        s('grandchild', { askedBy: 'area-c', parentSessionId: 'area-c' }),
        s('area-c', { askedBy: 'orchestrator', parentSessionId: 'orchestrator' }),
        s('area-d', { askedBy: 'orchestrator' }),
        s('great-grandchild', { askedBy: 'grandchild' }),
      ]),
    ).toEqual(['orchestrator', '  area-c', '    grandchild', '      great-grandchild', '  area-d'])
  })

  it('draws every session once even if the links make a loop, after the sessions that hang under nothing', () => {
    expect(shape([s('a', { askedBy: 'b' }), s('b', { askedBy: 'a' }), s('c')])).toEqual(['c', 'a', '  b'])
  })

  it('puts listed project-app sessions under their app and leaves a removed app in the project tree', () => {
    const grouped = groupProjectAppSessions(
      [
        s('ordinary'),
        s('builder', { appId: 'notes' }),
        s('builder-child', { appId: 'notes', askedBy: 'builder' }),
        s('app-agent', { appId: 'notes' }),
        s('started-agent', { askedBy: 'ordinary' }),
        s('worktree', { parentSessionId: 'ordinary' }),
        s('removed-app-agent', { appId: 'gone' }),
      ].map((x) => ({ ...x, projectId: 'p' })),
      ['notes'],
      'p',
    )

    expect(grouped.byApp.get('notes')?.map((session) => session.id)).toEqual(['builder', 'builder-child', 'app-agent'])
    expect(shape(grouped.byApp.get('notes') ?? [])).toEqual(['builder', '  builder-child', 'app-agent'])
    expect(shape(grouped.project)).toEqual(['ordinary', '  started-agent', '  worktree', 'removed-app-agent'])
  })

  it("leaves a place's app session in the project tree, not under the app row of the same id here (#2677)", () => {
    const own = s('own-agent', { projectId: 'p', appId: 'notes' })
    const there = s('m1.agent', { projectId: 'm1.pl', appId: 'notes', machine: 'm1' })
    const grouped = groupProjectAppSessions([own, there], ['notes'], 'p')
    expect(grouped.byApp.get('notes')).toEqual([own])
    expect(grouped.project).toEqual([there])
  })

  it('marks only an approval or pending question as an app session waiting on the person', () => {
    expect(appSessionsNeedAttention([s('finished', { state: 'waiting_input', pendingQuestions: [] })])).toBe(false)
    expect(appSessionsNeedAttention([s('approval', { state: 'waiting_approval', pendingQuestions: [] })])).toBe(true)
    expect(appSessionsNeedAttention([s('question', { state: 'idle', pendingQuestions: [{ requestId: 'question', questions: [] }] })])).toBe(true)
  })
})

describe('treeRows', () => {
  const list = [s('parent'), s('kid-1', { askedBy: 'parent' }), s('kid-2', { parentSessionId: 'parent' }), s('plain')]
  const shown = (rows: TreeRow[]): TreeRow[] => rows.flatMap((r) => [r, ...(r.folded ? [] : shown(r.below))])
  const rowsOf = (sessions: SessionSummary[], folded: string[]) =>
    shown(treeRows(sessions, (id) => folded.includes(id))).map((r) => `${'  '.repeat(r.depth)}${r.s.id}${r.below.length ? `(${r.below.length}${r.folded ? ' folded' : ''})` : ''}`)
  const shapeRows = (folded: string[]) => rowsOf(list, folded)

  it('lists the children under an open parent, with their count on the parent', () => {
    expect(shapeRows([])).toEqual(['parent(2)', '  kid-1', '  kid-2', 'plain'])
  })

  it('leaves the children out of a folded parent but keeps them countable', () => {
    expect(shapeRows(['parent'])).toEqual(['parent(2 folded)', 'plain'])
  })

  it('folds nothing for a session that has no children', () => {
    expect(shapeRows(['plain', 'kid-1'])).toEqual(['parent(2)', '  kid-1', '  kid-2', 'plain'])
  })

  const deep = [s('top'), s('mid', { askedBy: 'top' }), s('leaf', { askedBy: 'mid' }), s('next', { askedBy: 'top' })]

  it('gives each row its own children, a grandchild under its parent (#862)', () => {
    expect(rowsOf(deep, [])).toEqual(['top(2)', '  mid(1)', '    leaf', '  next'])
  })

  it('hides everything under a folded row, its children\'s children too', () => {
    expect(rowsOf(deep, ['top'])).toEqual(['top(2 folded)'])
    expect(rowsOf(deep, ['mid'])).toEqual(['top(2)', '  mid(1 folded)', '  next'])
  })

  it('keeps a folded row\'s children under it, so the group can fold away in its animation rather than vanish', () => {
    const [top] = treeRows(deep, (id) => id === 'top')
    expect(top!.folded).toBe(true)
    expect(top!.below.map((r) => r.s.id)).toEqual(['mid', 'next'])
    expect(top!.below[0]!.below.map((r) => r.s.id)).toEqual(['leaf'])
  })
})
