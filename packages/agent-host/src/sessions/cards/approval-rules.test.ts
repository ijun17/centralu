import { describe, expect, it } from 'vitest'
import { ApprovalRules } from './approval-rules.js'

type Row = { id: number; scope: string; matcher: string; decision: string; createdAt: number; projectId: string | null; sessionId: string | null }

const row = (over: Partial<Row>): Row => ({ id: 1, scope: 'session', matcher: 'ls', decision: 'allow', createdAt: 0, projectId: null, sessionId: 's1', ...over })

const rulesOver = (rows: Row[]) => new ApprovalRules({ store: { permissions: { listApprovalRules: () => rows } } } as never)

describe('the rules a session launches with', () => {
  it("never include a decision other than allow or a scope this build does not know, as a newer build may store one (#384)", () => {
    const rules = rulesOver([
      row({ id: 1, matcher: 'allowed' }),
      row({ id: 2, matcher: 'denied', decision: 'deny' }),
      row({ id: 3, matcher: 'future-decision', decision: 'ask-always' }),
      row({ id: 4, matcher: 'global', scope: 'global' }),
    ])
    expect(rules.rulesFor('s1', null)).toEqual(['allowed'])
  })

  it('leave out a project rule with no project, which an earlier build stored from a session with none, so it applies to no session', () => {
    const rules = rulesOver([row({ matcher: 'orphan', scope: 'project', sessionId: null, projectId: null })])
    expect(rules.rulesFor('s1', null)).toEqual([])
  })

  it("reach only the session a session rule names and only the project a project rule names", () => {
    const rules = rulesOver([
      row({ id: 1, matcher: 'mine' }),
      row({ id: 2, matcher: 'theirs', sessionId: 's2' }),
      row({ id: 3, matcher: 'project-mine', scope: 'project', sessionId: null, projectId: 'p1' }),
      row({ id: 4, matcher: 'project-theirs', scope: 'project', sessionId: null, projectId: 'p2' }),
    ])
    expect(rules.rulesFor('s1', 'p1')).toEqual(['mine', 'project-mine'])
  })
})
