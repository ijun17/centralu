import { describe, expect, it } from 'vitest'
import { Qualifier } from './qualifier.js'

/**
 * What a linked machine says about itself is not the hub's to pass on. `prefs_changed` (#1306) is about the machine's own
 * preferences, so a window of the hub, which reads the hub's, must never be told to read again because of it. An event with
 * no session is dropped anyway; one that names a session would pass as that session's, which is the case the explicit
 * rule is for.
 */
describe('a linked machine\'s events about itself', () => {
  const q = new Qualifier('m1', 1)

  it('drops prefs_changed, also when it names a session', () => {
    expect(q.event({ type: 'prefs_changed' })).toBeNull()
    expect(q.event({ type: 'prefs_changed', sessionId: 's1' })).toBeNull()
  })

  it('still passes an event of a type it does not know when it names a session, qualified (the case prefs_changed must not fall into)', () => {
    expect(q.event({ type: 'a_later_event', sessionId: 's1' })).toEqual({ type: 'a_later_event', sessionId: 'm1.s1' })
    expect(q.event({ type: 'a_later_event' })).toBeNull()
  })

  // #1712: the hub's link handles it before the qualifier; a hub build before it falls here and drops it, since it names no session
  it('drops host_credential_used, which a hub from before it does not know and which names no session', () => {
    expect(q.event({ type: 'host_credential_used', credential: { id: 'abab1212', label: 'x', created: 1, replaced: false, nonce: 'bm9uY2Vub25jZQ', check: 'c' } })).toBeNull()
  })
})

// #2677: a place says which hub's project it was made of; only that hub draws it inside the project, in its own terms
describe("a linked machine's place", () => {
  const place = { id: 'p9', name: 'shop', path: '/w/places/9/shop', placeOf: { hubId: 'hub-1', projectId: 'p-hub' } }

  it("keeps placeOf for the hub it was made for, and drops it for another hub or a hub that does not know its own id", () => {
    expect(new Qualifier('m1', 1, undefined, () => 'hub-1').project(place)).toMatchObject({ id: 'm1.p9', placeOf: { hubId: 'hub-1', projectId: 'p-hub' } })
    expect(new Qualifier('m1', 1, undefined, () => 'hub-2').project(place)).not.toHaveProperty('placeOf')
    expect(new Qualifier('m1', 1).project(place)).not.toHaveProperty('placeOf')
    expect(new Qualifier('m1', 1, undefined, () => 'hub-1').project({ ...place, placeOf: 'hub-1' })).not.toHaveProperty('placeOf')
  })
})

// #1604: the sender of the message a turn ran for is named as a message's sender is, or the hub could not match it to its own
describe('the origin a linked machine says a turn ran for', () => {
  const q = new Qualifier('m1', 1)

  it('qualifies the sender of the message, and passes a turn that names none as it came', () => {
    expect(q.event({ type: 'state_change', sessionId: 's1', state: 'working', origin: { seq: 4, from: { sessionId: '_hub-orchestrator', name: 'Parent' } } })).toEqual({
      type: 'state_change',
      sessionId: 'm1.s1',
      state: 'working',
      origin: { seq: 4, from: { sessionId: 'm1._hub-orchestrator', name: 'Parent' } },
    })
    expect(q.event({ type: 'state_change', sessionId: 's1', state: 'working' })).toEqual({ type: 'state_change', sessionId: 'm1.s1', state: 'working' })
  })
})

// R4: a hub's window hands off a linked machine's session there, and moves its grid panel by this event, both ids as it knows them
describe("a linked machine's handoff", () => {
  const q = new Qualifier('m1', 1)

  it('qualifies both the original and the successor', () => {
    expect(q.event({ type: 'session_handed_off', sessionId: 's1', to: 's2' })).toEqual({ type: 'session_handed_off', sessionId: 'm1.s1', to: 'm1.s2' })
  })
})
