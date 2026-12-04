import { describe, expect, it } from 'vitest'
import type { SessionInfo } from '@cc/protocol'
import { agentState, cleanUpDue, ownAgents, type OwnAgentsHost } from './own-agents.js'

describe('the answers that hand a child back (#690)', () => {
  it('is due only for its own child whose work is over: not cut short, limited, failed, or owing a report', () => {
    const child = (over: Partial<SessionInfo> = {}) => ({ id: 'c', askedBy: 'p', state: 'idle', interruption: null, ...over }) as unknown as SessionInfo
    expect(cleanUpDue(child(), 'p')).toBe(true)
    expect(cleanUpDue(child(), 'someone else')).toBe(false)
    expect(cleanUpDue(child({ askedBy: null }), 'p')).toBe(false)
    expect(cleanUpDue(child({ interruption: { reason: 'network' } as SessionInfo['interruption'] }), 'p')).toBe(false)
    expect(cleanUpDue(child({ state: 'error' }), 'p')).toBe(false)
    expect(cleanUpDue(child({ state: 'limited' }), 'p')).toBe(false)
    expect(cleanUpDue(child(), 'p', 'Its own background work is still running')).toBe(false)
  })

})

describe("whose agents list shows, and where each stands (#690 review)", () => {
  const info = (id: string, over: Partial<SessionInfo> = {}) =>
    ({ id, projectId: 'p1', askedBy: 'parent', parentSessionId: null, state: 'idle', interruption: null, pendingApproval: null, pendingQuestions: [], createdAt: 1, ...over }) as unknown as SessionInfo
  const hostWith = (sessions: SessionInfo[], opts: { trashing?: string[]; running?: string[] } = {}): OwnAgentsHost =>
    ({
      meta: new Map(sessions.map((s) => [s.id, s])),
      trashing: new Map((opts.trashing ?? []).map((id) => [id, Promise.resolve()])),
      children: { delegations: new Map((opts.running ?? []).map((id) => [`parent>${id}`, { sessionId: id, settled: false }])) },
    }) as unknown as OwnAgentsHost

  it("takes the caller's own children in its project, oldest first; not another project's, one being trashed, or a parentSessionId-only link", () => {
    const host = hostWith(
      [
        info('parent', { askedBy: null }),
        info('late', { createdAt: 3 }),
        info('early', { createdAt: 2 }),
        info('elsewhere', { projectId: 'p2' }),
        info('leaving'),
        info('legacy', { askedBy: null, parentSessionId: 'parent' }),
        info('theirs', { askedBy: 'sibling' }),
      ],
      { trashing: ['leaving'] },
    )
    expect(ownAgents(host, 'parent').map((s) => s.id)).toEqual(['early', 'late'])
  })

  it('a delegation still running reads as working, a stopped turn as stopped, a card as waiting', () => {
    const host = hostWith([info('parent', { askedBy: null })], { running: ['busy'] })
    expect(agentState(host, info('busy'))).toBe('working')
    expect(agentState(host, info('idle'))).toBe('finished')
    expect(agentState(host, info('cut', { interruption: { reason: 'network' } as SessionInfo['interruption'] }))).toBe('stopped')
    expect(agentState(host, info('limited', { state: 'limited' }))).toBe('stopped')
    expect(agentState(host, info('asks', { pendingQuestions: [{}] as unknown as SessionInfo['pendingQuestions'] }))).toBe('waiting')
    // The state says a card stands even where the card is not carried (#2158): waiting, as a card is
    expect(agentState(host, info('approves', { state: 'waiting_approval' }))).toBe('waiting')
  })

  // #2146 (owner decision 2026-11-09): a turn that ended while its own background work runs is not finished
  it('a turn ended while its own background commands or background subagents run reads as paused', () => {
    const host = hostWith([info('parent', { askedBy: null })])
    const task = (kind: 'agent' | 'shell', over = {}) => ({ id: `t-${kind}`, kind, description: kind, status: 'running' as const, ...over })
    const at = (state: string, tasks: object[]) => agentState(host, info('c', { state, backgroundTasks: tasks } as unknown as Partial<SessionInfo>))
    expect(at('waiting_input', [task('agent')])).toBe('paused')
    expect(at('idle', [task('shell')])).toBe('paused')
    // A timer a tool holds (`/loop`) or an ambient task is not work; ended work is not running
    expect(at('waiting_input', [task('shell', { timer: true }), task('agent', { ambient: true })])).toBe('finished')
    expect(at('waiting_input', [task('agent', { status: 'completed' })])).toBe('finished')
    // A turn that hit a limit or was cut short says so
    expect(at('limited', [task('agent')])).toBe('stopped')
    expect(agentState(host, info('cut', { backgroundTasks: [task('agent')], interruption: { reason: 'network' } } as unknown as Partial<SessionInfo>))).toBe('stopped')
  })
})
