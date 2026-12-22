import { describe, expect, it } from 'vitest'
import type { Interruption, SessionState } from './entities.js'
import { failureExcerpt } from './session-state.js'
import { inboxListing, turnStop } from './turn-stop.js'

const stop = (state: SessionState, interruption?: Interruption | null) => turnStop({ state, interruption })

describe('turnStop: why the last turn stopped, from what the host said (#698, #1415, #1549)', () => {
  it('is none while a turn runs, a reconnecting tool included, and after a turn that ended as asked', () => {
    expect(stop('working', { reason: 'network', at: 1 })).toBeNull()
    expect(stop('waiting_approval', { reason: 'limit', at: 1 })).toBeNull()
    expect(stop('working', { reason: 'reconnecting', at: 1 })).toBeNull()
    expect(stop('idle', { reason: 'reconnecting', at: 1 })).toBeNull()
    expect(stop('waiting_input')).toBeNull()
    expect(stop('idle', null)).toBeNull()
  })

  it('is a wait while Centralu continues it by itself, whatever the state it rests in', () => {
    const limit: Interruption = { reason: 'limit', at: 1, resetAt: 5, autoContinue: { at: 60_005, tries: 0 } }
    expect(stop('error', limit)).toEqual({ kind: 'wait', interruption: limit })
    const network: Interruption = { reason: 'network', at: 1, autoContinue: { tries: 2 } }
    expect(stop('waiting_input', network)).toEqual({ kind: 'wait', interruption: network })
  })

  it("is a plain stop once nothing continues it, with a limit's reset when the host knows it", () => {
    expect(stop('error', { reason: 'limit', at: 1, resetAt: 5 })).toEqual({ kind: 'stopped', reason: 'limit', resetAt: 5, error: true })
    expect(stop('error', { reason: 'limit', at: 1 })).toEqual({ kind: 'stopped', reason: 'limit', error: true })
    expect(stop('limited', { reason: 'limit', at: 1, autoContinue: { tries: 0 } })).toEqual({ kind: 'stopped', reason: 'limit', error: false })
    expect(stop('idle', { reason: 'quit', at: 1 })).toEqual({ kind: 'stopped', reason: 'quit', error: false })
    expect(stop('error', { reason: 'network', at: 1, resetAt: 5 })).toEqual({ kind: 'stopped', reason: 'network', error: true })
  })

  it('says how often Centralu continued a stop it then left to the person (#2360)', () => {
    expect(stop('error', { reason: 'limit', at: 1, resetAt: 5, gaveUpAfter: 3 })).toEqual({ kind: 'stopped', reason: 'limit', resetAt: 5, gaveUpAfter: 3, error: true })
    expect(stop('error', { reason: 'network', at: 1, gaveUpAfter: 5 })).toEqual({ kind: 'stopped', reason: 'network', gaveUpAfter: 5, error: true })
  })

  it('is an error when the state is error and no interruption says the turn was cut short', () => {
    expect(stop('error')).toEqual({ kind: 'error' })
    expect(stop('error', { reason: 'reconnecting', at: 1 })).toEqual({ kind: 'error' })
  })
})

describe('what the Inbox lists of a session (owner, 2026-12-22)', () => {
  const at = 1
  it('is every stop until it is read, an error and a card always, and a session at rest never', () => {
    const cases: [SessionState, Interruption['reason'] | null, ReturnType<typeof inboxListing>][] = [
      ['waiting_approval', null, 'always'],
      ['error', null, 'always'],
      ['working', 'reconnecting', 'always'],
      ['error', 'network', 'unread'],
      ['limited', 'limit', 'unread'],
      ['idle', 'quit', 'unread'],
      ['waiting_input', 'interrupted', 'unread'],
      ['working', 'network', 'never'],
      ['waiting_input', null, 'never'],
      ['limited', null, 'never'],
      ['idle', null, 'never'],
    ]
    expect(cases.map(([state, reason]) => [state, reason, inboxListing({ state, interruption: reason && { reason, at } })])).toEqual(cases)
  })

  it('is always a session with an open card, whatever state and stop it rests in', () => {
    expect(inboxListing({ state: 'idle', pendingQuestions: [{}], interruption: { reason: 'quit', at } })).toBe('always')
    expect(inboxListing({ state: 'working', pendingApproval: {} })).toBe('always')
  })

  it('the text of an error is one bounded line without the stderr of the tool', () => {
    expect(failureExcerpt('it broke. stderr: noise')).toBe('it broke.')
    expect(failureExcerpt('x'.repeat(5000))).toHaveLength(600)
  })
})
