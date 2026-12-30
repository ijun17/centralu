import { describe, expect, it } from 'vitest'
import type { Interruption, SessionState } from './entities.js'
import { failureExcerpt, unheard } from './session-state.js'
import { continuable, inInbox, stopSeen, turnStop, unseenStop, type StopMark } from './turn-stop.js'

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

  it('waits its turn behind a card that stands at rest, seen or not (#3328)', () => {
    const stopped = { state: 'waiting_input' as const, interruption: { reason: 'quit' as const, at: 1 } }
    expect([turnStop(stopped)?.kind, unseenStop(stopped)]).toEqual(['stopped', true])
    const asked = { ...stopped, pendingApproval: { requestId: 'r1' } }
    expect([turnStop(asked), unseenStop(asked)]).toEqual([null, false])
  })

  it('is a wait while Centralu continues it by itself, whatever the state it rests in', () => {
    const limit: Interruption = { reason: 'limit', at: 1, resetAt: 5, autoContinue: { at: 60_005, tries: 0 } }
    expect(stop('error', limit)).toEqual({ kind: 'wait', interruption: limit })
    const network: Interruption = { reason: 'network', at: 1, autoContinue: { tries: 2 } }
    expect(stop('waiting_input', network)).toEqual({ kind: 'wait', interruption: network })
    expect(stop('error', { ...network, reason: 'sign_in' })).toMatchObject({ kind: 'wait' })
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

  it('says when the stop left a message of the person undelivered (#3111)', () => {
    expect(stop('waiting_input', { reason: 'interrupted', at: 1, undelivered: true })).toEqual({ kind: 'stopped', reason: 'interrupted', undelivered: true, error: false })
  })

  it('offers to continue a wait and a turn cut short, and not an error or a message the agent never got (#3111)', () => {
    const offered = (state: SessionState, i?: Interruption) => continuable(stop(state, i))
    expect(offered('idle', { reason: 'network', at: 1, autoContinue: { tries: 1 } })).toBe(true)
    expect(offered('waiting_input', { reason: 'interrupted', at: 1 })).toBe(true)
    expect(offered('waiting_input', { reason: 'interrupted', at: 1, undelivered: true })).toBe(false)
    expect(offered('error')).toBe(false)
    expect(offered('idle')).toBe(false)
  })

  it('offers to continue a turn that was cut over a message the agent never got, and not an error over one (#3166)', () => {
    const offered = (state: SessionState, reason: Interruption['reason']) => continuable(stop(state, { reason, at: 1, undelivered: true }))
    expect((['limit', 'network', 'quit', 'shutdown'] as const).map((reason) => offered('idle', reason))).toEqual([true, true, true, true])
    expect([offered('error', 'network'), offered('error', 'interrupted')]).toEqual([true, false])
  })

  it('is an error when the state is error and no interruption says the turn was cut short', () => {
    expect(stop('error')).toEqual({ kind: 'error' })
    expect(stop('error', { reason: 'reconnecting', at: 1 })).toEqual({ kind: 'error' })
  })
})

describe('what the Inbox lists of a session (owner, 2026-12-22)', () => {
  const at = 1
  it('is every stop until it is seen, an error and a card always, and a session at rest never', () => {
    const cases: [SessionState, Interruption['reason'] | null, unseen: boolean, seen: boolean][] = [
      ['waiting_approval', null, true, true],
      ['error', null, true, true],
      ['working', 'reconnecting', true, true],
      ['error', 'network', true, false],
      ['limited', 'limit', true, false],
      ['idle', 'quit', true, false],
      ['waiting_input', 'interrupted', true, false],
      ['working', 'network', false, false],
      ['waiting_input', null, false, false],
      ['limited', null, false, false],
      ['idle', null, false, false],
    ]
    const listed = (state: SessionState, reason: Interruption['reason'] | null, seen: boolean) => inInbox({ state, interruption: reason && { reason, at, seen } })
    expect(cases.map(([state, reason]) => [state, reason, listed(state, reason, false), listed(state, reason, true)])).toEqual(cases)
  })

  it('is always a session with an open card, whatever state and stop it rests in', () => {
    expect(inInbox({ state: 'idle', pendingQuestions: [{}], interruption: { reason: 'quit', at, seen: true } })).toBe(true)
    expect(inInbox({ state: 'working', pendingApproval: {} })).toBe(true)
  })

  it('the text of an error is one bounded line without the stderr of the tool', () => {
    expect(failureExcerpt('it broke. stderr: noise')).toBe('it broke.')
    expect(failureExcerpt('x'.repeat(5000))).toHaveLength(600)
  })
})

describe('a stop the person has seen (#3098)', () => {
  const quit: Interruption = { reason: 'quit', at: 3 }

  it('is seen by a mark that names it, never by one that names none, and only once', () => {
    const by = (mark: StopMark, interruption: Interruption = quit) => {
      const row = { state: 'idle', lastSeq: 5, interruption }
      return stopSeen(row, mark)
    }
    expect(by({ seq: 9 })).toBeNull()
    expect([2, 3, 4].map((at) => by({ seq: 9, at })?.seen ?? false)).toEqual([false, true, false])
    expect(by({ seq: 0, at: 3 })).toEqual({ ...quit, seen: true })
    expect(by({ seq: 9, at: 3 }, { ...quit, seen: true })).toBeNull()
    expect(stopSeen({ state: 'working', interruption: quit }, { at: 3 })).toBeNull()
    expect(stopSeen({ state: 'error' }, { at: 3 })).toBeNull()
  })

  it('is seen in a turn too when it is a lost message and the mark names it (#3142)', () => {
    const lost: Interruption = { reason: 'interrupted', at: 3, undelivered: true }
    const inTurn = (interruption: Interruption, mark: StopMark) => stopSeen({ state: 'working', interruption }, mark)
    expect(inTurn(lost, { seq: 0, at: 3 })).toEqual({ ...lost, seen: true })
    expect(inTurn(lost, { seq: 9 })).toBeNull()
    expect(inTurn({ reason: 'reconnecting', at: 3 }, { seq: 0, at: 3 })).toBeNull()
  })

  it('stays unseen when its machine goes away in a turn that began after a lost message (#3142)', () => {
    const interruption: Interruption = { reason: 'interrupted', at: 3, undelivered: true }
    expect(inInbox(unheard({ state: 'working', interruption }))).toBe(true)
  })
})
