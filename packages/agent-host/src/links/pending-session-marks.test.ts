import { describe, expect, it } from 'vitest'
import type { HeadersMirror } from './link-deps.js'
import { heldSessionMarks } from './links-world.test-helpers.js'
import { PendingSessionMarks } from './pending-session-marks.js'

function world() {
  const sessions: Record<string, unknown>[] = [
    { id: 's1', state: 'waiting_input', lastSeq: 5, interruption: { reason: 'quit', at: 1 } },
    { id: 's2', state: 'error', lastSeq: 4 },
  ]
  const mirror: HeadersMirror = {
    read: (machine, kind) => (machine === 'm1' && kind === 'sessions' ? sessions : null),
    replace: () => {},
    upsertSession: () => {},
    session: () => undefined,
    patchSession: () => {},
    patchSessions: () => {},
    removeSession: () => {},
    forget: () => {},
  }
  const list = heldSessionMarks()
  const heard: unknown[] = []
  const lines: string[] = []
  const marks = new PendingSessionMarks({ machine: { id: 'm1', name: 'Desk' }, list, mirror, heard: (e) => void heard.push(e), log: (l) => void lines.push(l) })
  return { list, heard, lines, marks }
}

describe('Done kept for a machine that is away (#2815)', () => {
  it('shows a stop as seen once a mark reaches or names it, keeps one mark per session at the highest seq and the stop it named, and clears only an error the row showed', () => {
    const { list, heard, marks } = world()
    const seen = { type: 'interruption', sessionId: 's1', interruption: { reason: 'quit', at: 1, seen: true } }
    expect(marks.keep('s1', { seq: 3 }, false)).toEqual({ cleared: false, newer: false })
    expect(heard).toEqual([])
    marks.keep('s1', { seq: 5 }, false)
    expect(heard.splice(0)).toEqual([seen])
    marks.keep('s1', { seq: 3, at: 2 }, false)
    expect(heard).toEqual([])
    marks.keep('s1', { seq: 3, at: 1 }, false)
    expect(heard.splice(0)).toEqual([seen])
    expect(list.read()).toEqual([{ machine: 'm1', sessionId: 's1', seq: 5, at: 1, clear: false }])
    expect(marks.keep('s1', { seq: 3 }, true)).toEqual({ cleared: false, newer: false })
    expect(list.read()).toEqual([{ machine: 'm1', sessionId: 's1', seq: 5, at: 1, clear: true }])
    expect(heard.splice(0)).toEqual([seen])

    expect(marks.keep('s2', { seq: 4 }, true)).toEqual({ cleared: true, newer: false })
    expect(heard).toEqual([{ type: 'state_change', sessionId: 's2', state: 'idle', reason: 'error_cleared' }])
  })

  it('gives each mark at the hello by the call Done would have made, lets go of a refused one, and keeps them all when the link goes', async () => {
    const { list, lines, marks } = world()
    marks.keep('s1', { seq: 5, at: 1 }, false)
    marks.keep('s2', { seq: 4 }, true)
    marks.keep('s3', { seq: 1 }, false)
    const calls: unknown[] = []
    let up = false
    await marks.apply(async (method, params) => {
      calls.push({ method, params })
      throw new Error('link closed')
    }, () => up)
    expect(list.read()).toHaveLength(3)

    up = true
    calls.length = 0
    await marks.apply(async (method, params) => {
      calls.push({ method, params })
      if (method === 'sessions.clearError') throw new Error('Session s2 not found')
      return { ok: true }
    }, () => up)
    expect(calls).toEqual([
      { method: 'sessions.markRead', params: { sessionId: 's1', seq: 5, at: 1 } },
      { method: 'sessions.clearError', params: { sessionId: 's2', seq: 4 } },
      { method: 'sessions.markRead', params: { sessionId: 's3', seq: 1 } },
    ])
    expect(list.read()).toEqual([])
    expect(lines).toEqual(['[links] Desk: could not give the Done kept while it was away: Session s2 not found'])
  })

  it('keeps a mark given again while it was being given, and forgets a removed machine', async () => {
    const { list, marks } = world()
    marks.keep('s1', { seq: 5 }, false)
    await marks.apply(async () => void marks.keep('s1', { seq: 9 }, false), () => true)
    expect(list.read()).toEqual([{ machine: 'm1', sessionId: 's1', seq: 9, clear: false }])
    await marks.apply(async () => void marks.keep('s1', { seq: 9 }, true), () => true)
    expect(list.read()).toEqual([{ machine: 'm1', sessionId: 's1', seq: 9, clear: true }])
    await marks.apply(async () => void marks.keep('s1', { seq: 9, at: 7 }, true), () => true)
    expect(list.read()).toEqual([{ machine: 'm1', sessionId: 's1', seq: 9, at: 7, clear: true }])
    expect(marks.unasked).toBe(true)
    marks.forget()
    expect(list.read()).toEqual([])
    expect(marks.unasked).toBe(false)
  })
})
