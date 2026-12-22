import { describe, expect, it } from 'vitest'
import type { Interruption, SessionState } from '@cc/protocol/client'
import { buildInbox, countWaiting } from '../inbox/inbox.js'
import { doneMeans, sessionLook, toolStuck, waitsFor } from './attention.js'

const STATES: SessionState[] = ['idle', 'working', 'waiting_approval', 'waiting_input', 'limited', 'error']
const REASONS: (Interruption['reason'] | null)[] = [null, 'network', 'limit', 'quit', 'shutdown', 'interrupted', 'reconnecting']
const question = [{ requestId: 'q', questions: [] }]
const session = (state: SessionState, reason: Interruption['reason'] | null = null, read = false, asks = false) => ({
  id: 's', projectId: 'p', name: 's', waitingSince: null, lastSeq: 2, lastReadSeq: read ? 2 : 1,
  state, interruption: reason && { reason, at: 1 }, pendingQuestions: asks ? question : [],
})
const every = STATES.flatMap((state) => REASONS.flatMap((reason) => [false, true].flatMap((read) => [false, true].map((asks) => session(state, reason, read, asks)))))

describe('one answer for what a session shows (#2953)', () => {
  it.each(every)('$state, $interruption.reason, read to $lastReadSeq, $pendingQuestions.length asked: the mark, the Inbox and its count agree', (s) => {
    const waits = waitsFor(s)
    const look = sessionLook(s)
    expect(buildInbox([s], 0)).toHaveLength(waits === null ? 0 : 1)
    expect(countWaiting([s])).toEqual({ total: waits ? 1 : 0, answers: waits === 'answer' ? 1 : 0, stops: waits === 'look' ? 1 : 0 })
    expect(look === 'waiting').toBe(waits === 'answer')
    if (look === 'stopped') expect(waits).toBe('look')
    if (waits === 'look') expect(look).toBe(s.state === 'working' ? 'working' : 'stopped')
  })

  it('a stop with a known cause is marked until it is read, whatever state its turn ended in (owner, 2026-12-23)', () => {
    for (const [state, reason] of [['error', 'network'], ['limited', 'limit'], ['error', 'limit'], ['idle', 'quit'], ['waiting_input', 'interrupted']] as const) {
      expect(sessionLook(session(state, reason))).toBe('stopped')
      expect(sessionLook(session(state, reason, true))).toBe('finished')
    }
  })

  it('an error with no known cause stays marked once read, until Done', () => {
    expect(sessionLook(session('error', null, true))).toBe('stopped')
  })

  it('a tool that retries is working, and the Inbox still lists it', () => {
    expect(sessionLook(session('working', 'reconnecting', true))).toBe('working')
    expect(waitsFor(session('working', 'reconnecting', true))).toBe('look')
  })
})

describe('what Done does', () => {
  it('clears an error, marks a stop or a new app read, and does nothing to a card or a retrying tool', () => {
    expect(doneMeans(session('error'))).toBe('clearError')
    expect(doneMeans(session('error', 'network', true))).toBe('clearError')
    expect(doneMeans(session('idle', 'quit'))).toBe('markRead')
    expect(doneMeans({ ...session('waiting_input'), arrival: {} })).toBe('markRead')
    expect(doneMeans(session('idle', 'quit', false, true))).toBeNull()
    expect(doneMeans(session('working', 'reconnecting'))).toBeNull()
    expect(doneMeans(session('waiting_input'))).toBeNull()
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
