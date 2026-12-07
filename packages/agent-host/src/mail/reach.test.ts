/**
 * Who may write to whom, and what trust means (docs/plans/mailbox.md §7.1, §7.2), asked of the host's table.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { A, B, C, ORC, W, addr, world } from './messages.test-helpers.js'
import { PERSON, sessionAddress } from '../kernel/address.js'

afterEach(() => {
  vi.doUnmock('./rules.js')
  vi.resetModules()
})

describe('trust (§7.2)', () => {
  it('untrusted: no project is trusted, a known project reads its flag, an unknown id is untrusted', () => {
    const { reach, projects } = world()
    expect(reach.untrusted(null)).toBe(false)
    expect(reach.untrusted('p1')).toBe(false)
    expect(reach.untrusted('px')).toBe(true)
    expect(reach.untrusted('deleted')).toBe(true)
    // Read live, never cached
    projects.set('px', { trusted: true })
    expect(reach.untrusted('px')).toBe(false)
    projects.delete('p1')
    expect(reach.untrusted('p1')).toBe(true)
  })
})

describe('who may write to whom (§7.1)', () => {
  it('lets a session write to a session here, the person and the Assistant, and the person and Centralu write to a session', () => {
    const { reach } = world()
    expect(reach.mayWrite(A, B)).toBeNull()
    expect(reach.mayWrite(A, C)).toBeNull()
    expect(reach.mayWrite(A, PERSON)).toBeNull()
    expect(reach.mayWrite(A, ORC)).toBeNull()
    expect(reach.mayWrite(ORC, A)).toBeNull()
    expect(reach.mayWrite(PERSON, A)).toBeNull()
    expect(reach.mayWrite('centralu', A)).toBeNull()
  })

  it('refuses a session that is gone, one on another computer, and a sender that is gone', () => {
    const { reach, sessions } = world()
    sessions.set('away', { projectId: 'p1', here: false })
    expect(reach.mayWrite(A, addr('never'))).toBe('gone')
    expect(reach.mayWrite(A, addr('away'))).toBe('gone')
    expect(reach.mayWrite(PERSON, addr('away'))).toBe('gone')
    expect(reach.mayWrite(addr('away'), A)).toBe('gone')
    expect(reach.mayWrite(addr('never'), A)).toBe('gone')
  })

  it('refuses Centralu and apps as receivers, and anything that is not an address', () => {
    const { reach } = world()
    expect(reach.mayWrite(A, 'centralu')).toBe('not_allowed')
    expect(reach.mayWrite(A, 'app:hub-aaaaaaaa/p1/board')).toBe('not_allowed')
    expect(reach.mayWrite(A, 'nonsense')).toBe('bad_address')
    expect(reach.mayWrite('nonsense', A)).toBe('bad_address')
  })

  it('an app writes to a session here, as the broker decides which (design §7, §12), and takes no mail itself; it is named by its name', async () => {
    const { mailReach } = await import('./reach.js')
    const app = 'app:hub-aaaaaaaa/p1/board'
    const userApp = 'app:hub-aaaaaaaa/user/notes'
    const named: unknown[] = []
    const reach = mailReach({
      hostId: 'hub-aaaaaaaa',
      session: (id) => (id === 'a' || id === 'b' ? { projectId: 'p1', askedBy: null, here: true, host: 'here' } : undefined),
      assistantId: () => null,
      appName: (a) => (named.push(a), a.appId === 'board' ? 'Board' : undefined),
      project: () => ({ trusted: true }),
      shown: (a) => a,
    })
    expect(reach.mayWrite(app, A)).toBeNull()
    expect(reach.mayWrite(app, B)).toBeNull()
    expect(reach.mayWrite(app, PERSON)).toBe('not_allowed')
    expect(reach.mayWrite(A, app)).toBe('not_allowed')
    expect([reach.labelOf(app), reach.labelOf(userApp)]).toEqual(['Board', 'notes'])
    expect(named).toEqual([{ projectId: 'p1', appId: 'board' }, { projectId: null, appId: 'notes' }])
  })
})

describe('what the service reads of a session', () => {
  it("a session of this host with no starter here has the session of another computer that started it as its parent; none elsewhere does (#2520)", async () => {
    const { mailReach } = await import('./reach.js')
    const starter = sessionAddress('hub-bbbbbbbb', 'h1')
    const session = (host: 'here' | 'elsewhere', askedBy: string | null = null) => ({ projectId: 'p1', askedBy, here: true, host })
    const reach = mailReach({
      hostId: 'hub-aaaaaaaa',
      session: (id) => ({ w: session('here'), asked: session('here', 'a'), 'm1.x': session('elsewhere') })[id],
      starterElsewhere: () => starter,
      foreign: (a) => (a === sessionAddress('hub-cccccccc', 'w') ? { name: 'there' } : undefined),
      assistantId: () => null,
      appName: () => undefined,
      project: () => ({ trusted: true }),
      shown: (a) => a,
    })
    expect(reach.parentOf(sessionAddress('hub-aaaaaaaa', 'w'))).toBe(starter)
    // Its own starter here comes first
    expect(reach.parentOf(sessionAddress('hub-aaaaaaaa', 'asked'))).toBe(sessionAddress('hub-aaaaaaaa', 'a'))
    expect(reach.parentOf(sessionAddress('hub-aaaaaaaa', 'm1.x'))).toBeNull()
    expect(reach.parentOf(sessionAddress('hub-cccccccc', 'w'))).toBeNull()
  })

  it('knows the Assistant, a session’s project, parent and name', () => {
    const { reach } = world()
    expect(reach.isAssistant(ORC)).toBe(true)
    expect(reach.isAssistant(A)).toBe(false)
    expect(reach.isAssistant(PERSON)).toBe(false)
    expect(reach.projectOf(W)).toBe('p1')
    expect(reach.projectOf(ORC)).toBeNull()
    expect(reach.projectOf(PERSON)).toBeNull()
    expect(reach.parentOf(W)).toBe(A)
    expect(reach.parentOf(A)).toBeNull()
    expect(reach.labelOf(W)).toBe('worker')
    expect(reach.labelOf(addr('ghost'))).toBe('ghost')
    expect(reach.projectLabel('px')).toBe('Pex')
    expect(reach.projectLabel('p2')).toBe('p2')
  })

  it('gone: a session of this host in the trash or deleted, never one here, the person or a session of another computer', () => {
    const { reach, sessions } = world()
    sessions.set('away', { projectId: 'p1', here: false })
    expect(reach.gone(addr('away'))).toBe(true)
    expect(reach.gone(addr('never'))).toBe(true)
    expect(reach.gone(A)).toBe(false)
    expect(reach.gone(PERSON)).toBe(false)
    expect(reach.gone(sessionAddress('hub-bbbbbbbb', 'a'))).toBe(false)
  })

  it('looks up only the sessions of this host: an address on another computer is no session here, whatever its id', () => {
    const { reach } = world()
    const other = sessionAddress('hub-bbbbbbbb', 'a')
    expect(reach.projectOf(other)).toBeNull()
    expect(reach.labelOf(other)).toBe('hub-bbbbbbbb.a')
    expect(reach.isAssistant(sessionAddress('hub-bbbbbbbb', 'orc'))).toBe(false)
    expect(reach.mayWrite(A, other)).toBe('elsewhere')
    expect(reach.mayWrite(PERSON, other)).toBe('elsewhere')
    expect(reach.mayWrite(other, A)).toBe('gone')
  })
})
