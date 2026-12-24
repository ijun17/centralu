import { describe, expect, it } from 'vitest'
import type { MailParty } from '@cc/protocol'
import { partyName, partyOnComputer } from './mail-party.js'

const party = (over: Partial<MailParty>): MailParty => ({ address: 'x', kind: 'session', sessionId: null, name: null, state: null, ...over })

describe('naming the parties', () => {
  it('the person is You, Centralu is Centralu, and a session or an app is its name, or what it was when it is gone', () => {
    expect(partyName(party({ kind: 'person', address: 'person' }))).toBe('You')
    expect(partyName(party({ kind: 'centralu' }))).toBe('Centralu')
    expect(partyName(party({ name: 'Parser' }))).toBe('Parser')
    expect(partyName(party({}))).toBe('A session that is gone')
    expect(partyName(party({ kind: 'app', name: 'board' }))).toBe('board')
    expect(partyName(party({ kind: 'robot', address: 'robot:1' }))).toBe('robot:1')
  })
})

describe('telling the computer of a session apart from its name', () => {
  const machines = { m1: { name: 'Studio' }, m10: { name: 'Box on Desk' } }
  const on = (over: Partial<MailParty>, own: string | null = null) => partyOnComputer(party(over), machines, own)

  it('takes the name of the computer the session is on, never a word of the session’s own name', () => {
    expect(on({ sessionId: 'm1.w1', name: 'Work on mail on Studio' })).toEqual({ name: 'Work on mail', computer: 'Studio' })
    expect(on({ sessionId: 'm10.w1', name: 'Docs on Box on Desk' })).toEqual({ name: 'Docs', computer: 'Box on Desk' })
    expect(on({ sessionId: 's1', name: 'Work on Studio' })).toEqual({ name: 'Work on Studio', computer: null })
  })

  it('reads this computer’s own session as another computer named it, by the name it has here', () => {
    expect(on({ sessionId: 's1', name: 'Work on mail on Desk' }, 'Work on mail')).toEqual({ name: 'Work on mail', computer: 'Desk' })
    expect(on({ sessionId: 's1', name: 'Work on mail on Desk' }, 'Renamed since')).toEqual({ name: 'Work on mail on Desk', computer: null })
    expect(on({ sessionId: 's1', name: 'Work on mail on Desk' }, 'Work')).toEqual({ name: 'Work on mail on Desk', computer: null })
  })

  it('keeps the name whole when the computer has another name by now, or the party is no session', () => {
    expect(on({ sessionId: 'm1.w1', name: 'Docs on Laptop' })).toEqual({ name: 'Docs on Laptop', computer: null })
    expect(on({ sessionId: 'm1.w1' })).toEqual({ name: 'A session that is gone', computer: null })
    expect(on({ kind: 'person' })).toEqual({ name: 'You', computer: null })
  })
})
