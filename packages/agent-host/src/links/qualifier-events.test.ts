import { describe, expect, it } from 'vitest'
import { Qualifier } from './qualifier.js'

describe('a linked machine\'s events about itself', () => {
  const q = new Qualifier('m1', 1)

  it('drops prefs_changed, also when it names a session', () => {
    expect(q.event({ type: 'prefs_changed' })).toBeNull()
    expect(q.event({ type: 'grid_changed' })).toBeNull()
    expect(q.event({ type: 'prefs_changed', sessionId: 's1' })).toBeNull()
  })

  it('still passes an event of a type it does not know when it names a session, qualified (the case prefs_changed must not fall into)', () => {
    expect(q.event({ type: 'a_later_event', sessionId: 's1' })).toEqual({ type: 'a_later_event', sessionId: 'm1.s1' })
    expect(q.event({ type: 'a_later_event' })).toBeNull()
  })

  it("passes reports_changed, so the hub's Report view lists that machine's reports again (#2919)", () => {
    expect(q.event({ type: 'reports_changed' })).toEqual({ type: 'reports_changed' })
  })

  it('drops host_credential_used, which a hub from before it does not know and which names no session', () => {
    expect(q.event({ type: 'host_credential_used', credential: { id: 'abab1212', label: 'x', created: 1, replaced: false, nonce: 'bm9uY2Vub25jZQ', check: 'c' } })).toBeNull()
  })
})

describe("a linked machine's mini app", () => {
  it('names the projects it is used in as that machine\'s, and says nothing of them for a host that does not', () => {
    const q = new Qualifier('m1', 1)
    expect(q.app({ appId: 'memory', projectId: 'p1', usedIn: ['p1', 'p2'] })).toEqual({ appId: 'memory', projectId: 'm1.p1', usedIn: ['m1.p1', 'm1.p2'], machine: 'm1' })
    expect(q.app({ appId: 'memory', projectId: 'p1' })).not.toHaveProperty('usedIn')
  })
})

describe("a linked machine's place", () => {
  const place = { id: 'p9', name: 'shop', path: '/w/places/9/shop', placeOf: { hubId: 'hub-1', projectId: 'p-hub' } }

  it("keeps placeOf for the hub it was made for, and drops it for another hub or a hub that does not know its own id", () => {
    expect(new Qualifier('m1', 1, undefined, () => 'hub-1').project(place)).toMatchObject({ id: 'm1.p9', placeOf: { hubId: 'hub-1', projectId: 'p-hub' } })
    expect(new Qualifier('m1', 1, undefined, () => 'hub-2').project(place)).not.toHaveProperty('placeOf')
    expect(new Qualifier('m1', 1).project(place)).not.toHaveProperty('placeOf')
    expect(new Qualifier('m1', 1, undefined, () => 'hub-1').project({ ...place, placeOf: 'hub-1' })).not.toHaveProperty('placeOf')
  })
})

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

describe("a linked machine's handoff", () => {
  const q = new Qualifier('m1', 1)

  it('qualifies both the original and the successor', () => {
    expect(q.event({ type: 'session_handed_off', sessionId: 's1', to: 's2' })).toEqual({ type: 'session_handed_off', sessionId: 'm1.s1', to: 'm1.s2' })
  })
})
