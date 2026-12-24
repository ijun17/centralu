import { describe, expect, it } from 'vitest'
import type { Interruption, SessionState } from '@cc/protocol'
import { foldSummary } from './fold.js'

const of = (...states: SessionState[]) => states.map((state) => ({ state, pendingQuestions: [] }))

describe('foldSummary (#205)', () => {
  it('counts waiting sessions and working sessions separately per state — never summed', () => {
    expect(
      foldSummary(of('working', 'waiting_approval', 'idle', 'waiting_input', 'waiting_approval', 'working', 'working')),
    ).toEqual([
      { look: 'waiting', count: 2 },
      { look: 'working', count: 3 },
    ])
  })

  it('is in urgency order — approval, error, working', () => {
    expect(foldSummary(of('working', 'waiting_input', 'error', 'waiting_approval')).map((x) => x.look)).toEqual([
      'waiting',
      'stopped',
      'working',
    ])
  })

  it('counts error too — it is a state the inbox counts as a waiting session', () => {
    expect(foldSummary(of('error', 'idle'))).toEqual([{ look: 'stopped', count: 1 }])
  })

  it('does not count an idle (waiting_input) session', () => {
    expect(foldSummary(of('waiting_input'))).toEqual([])
  })

  it('counts an open question as an approval, as the inbox lists it, working or not', () => {
    const asking = { pendingQuestions: [{ requestId: 'q', questions: [] }] }
    expect(foldSummary([{ state: 'working', ...asking }])).toEqual([{ look: 'waiting', count: 1 }])
    expect(foldSummary([{ state: 'waiting_input', ...asking }])).toEqual([{ look: 'waiting', count: 1 }])
  })

  it('counts a session whose turn ended while its own background work runs in its own chip, not as working', () => {
    const run = (kind: 'agent' | 'shell', over = {}) => ({ id: `${kind}-${Math.random()}`, kind, description: kind, status: 'running' as const, ...over })
    const at = (state: SessionState, backgroundTasks: ReturnType<typeof run>[], over = {}) => ({ state, pendingQuestions: [], backgroundTasks, ...over })
    expect(foldSummary([at('waiting_input', [run('agent'), run('agent'), run('agent'), run('shell')]), at('idle', [run('shell')]), at('working', [])])).toEqual([
      { look: 'working', count: 1 },
      { look: 'paused', count: 2 },
    ])
    expect(foldSummary([at('waiting_input', [run('shell', { timer: true }), run('agent', { ambient: true }), run('agent', { status: 'completed' })])])).toEqual([])
    expect(foldSummary([at('waiting_input', [run('agent')], { interruption: { reason: 'network', at: 1 } })])).toEqual([{ look: 'stopped', count: 1 }])
    expect(foldSummary([at('waiting_input', [run('agent')], { interruption: { reason: 'network', at: 1, seen: true } })])).toEqual([])
    expect(foldSummary([at('limited', [run('agent')])])).toEqual([])
  })

  it('counts a tool that retries as working, and a stop only until it is seen, as the marks of its sessions do (#2953)', () => {
    const cut = (state: SessionState, reason: Interruption['reason'], seen = false) => ({ state, pendingQuestions: [], interruption: { reason, at: 1, seen } })
    expect(foldSummary([cut('working', 'reconnecting')])).toEqual([{ look: 'working', count: 1 }])
    expect(foldSummary([cut('limited', 'limit'), cut('error', 'network')])).toEqual([{ look: 'stopped', count: 2 }])
    expect(foldSummary([cut('limited', 'limit', true), cut('error', 'network', true)])).toEqual([])
  })

  it('says nothing when only idle or rate-limited sessions are present', () => {
    expect(foldSummary(of('idle', 'limited', 'idle'))).toEqual([])
    expect(foldSummary([])).toEqual([])
  })
})
