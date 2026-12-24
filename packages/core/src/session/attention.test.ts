import { describe, expect, it } from 'vitest'
import type { Interruption, SessionState } from '@cc/protocol/client'
import { buildInbox, countWaiting } from '../inbox/inbox.js'
import { sessionLook, takesDone, toolStuck, waitsFor } from './attention.js'

const STATES: SessionState[] = ['idle', 'working', 'waiting_approval', 'waiting_input', 'limited', 'error']
const REASONS: (Interruption['reason'] | null)[] = [null, 'network', 'limit', 'quit', 'shutdown', 'interrupted', 'reconnecting']
const question = [{ requestId: 'q', questions: [] }]
const session = (state: SessionState, reason: Interruption['reason'] | null = null, seen = false, asks = false) => ({
  id: 's', projectId: 'p', name: 's', waitingSince: null,
  state, interruption: reason && { reason, at: 1, seen }, pendingQuestions: asks ? question : [],
})
const every = STATES.flatMap((state) => REASONS.flatMap((reason) => [false, true].flatMap((seen) => [false, true].map((asks) => session(state, reason, seen, asks)))))

describe('one answer for what a session shows (#2953)', () => {
  it.each(every)('$state, $interruption.reason, seen $interruption.seen, $pendingQuestions.length asked: the mark, the Inbox and its count agree', (s) => {
    const waits = waitsFor(s)
    const look = sessionLook(s)
    expect(buildInbox([s], 0)).toHaveLength(waits === null ? 0 : 1)
    expect(countWaiting([s])).toEqual({ total: waits ? 1 : 0, answers: waits === 'answer' ? 1 : 0, stops: waits === 'look' ? 1 : 0 })
    expect(look === 'waiting').toBe(waits === 'answer')
    if (look === 'stopped') expect(waits).toBe('look')
    if (waits === 'look') expect(look).toBe(s.state === 'working' ? 'working' : 'stopped')
  })

  it('a stop with a known cause is marked until it is seen, whatever state its turn ended in (owner, 2026-12-23)', () => {
    for (const [state, reason] of [['error', 'network'], ['limited', 'limit'], ['error', 'limit'], ['idle', 'quit'], ['waiting_input', 'interrupted']] as const) {
      expect(sessionLook(session(state, reason))).toBe('stopped')
      expect(sessionLook(session(state, reason, true))).toBe('finished')
    }
  })

  it('an error with no known cause stays marked until Done', () => {
    expect(sessionLook(session('error'))).toBe('stopped')
  })

  it('a tool that retries is working, and the Inbox still lists it', () => {
    expect(sessionLook(session('working', 'reconnecting', true))).toBe('working')
    expect(waitsFor(session('working', 'reconnecting', true))).toBe('look')
  })
})

describe('what Done takes out of the Inbox', () => {
  it('is an error, a stop and a new app, and not a card or a retrying tool', () => {
    expect(takesDone(session('error'))).toBe(true)
    expect(takesDone(session('idle', 'quit'))).toBe(true)
    expect(takesDone({ ...session('waiting_input'), arrival: {} })).toBe(true)
    expect(takesDone(session('waiting_approval', 'quit', false, true))).toBe(false)
    expect(takesDone(session('working', 'reconnecting'))).toBe(false)
    expect(takesDone(session('waiting_input'))).toBe(false)
  })
})

describe('when a hand-off suggests another tool', () => {
  const standing = (state: SessionState, reason: Interruption['reason'] | null = null, limit: object | null = null) => ({ state, limit, interruption: reason && { reason, at: 1 } })
  it('after an error or a usage limit, also once the session woke and only its stop says so', () => {
    expect(toolStuck(standing('error'))).toBe(true)
    expect(toolStuck(standing('limited', 'limit', {}))).toBe(true)
    expect(toolStuck(standing('idle', 'limit'))).toBe(true)
    expect(toolStuck(standing('idle', 'quit'))).toBe(false)
    expect(toolStuck(standing('waiting_input'))).toBe(false)
  })
})
