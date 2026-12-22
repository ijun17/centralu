import { describe, expect, it } from 'vitest'
import type { MailParty } from '@cc/protocol'
import { choicesLabel, mailStateLabel } from './mailLabels.js'

const party = (over: Partial<MailParty>): MailParty => ({ address: 'x', kind: 'session', sessionId: null, name: null, state: null, ...over })
const session = party({ kind: 'session', name: 'worker' })
const person = party({ kind: 'person', address: 'person' })

describe('a mail’s marks', () => {
  it('says whose reply it waits on while its mark is up, Answered once a reply took it off, and nothing for a mail that needs none or was marked done', () => {
    expect(mailStateLabel({ needsReply: true, answered: false, to: person })).toBe('Waiting on you')
    expect(mailStateLabel({ needsReply: true, answered: false, to: session })).toBe('Needs a reply')
    expect(mailStateLabel({ needsReply: false, answered: true, to: person })).toBe('Answered')
    expect(mailStateLabel({ needsReply: false, answered: false, to: person })).toBe('')
  })
})

describe('a mail’s choices', () => {
  it('ask for a pick while open, then say what became of them', () => {
    expect(choicesLabel(false, false, true)).toBe('Waiting for your answer')
    expect(choicesLabel(true, true, false)).toBe('You chose')
    expect(choicesLabel(true, false, false)).toBe('Answered')
    expect(choicesLabel(false, false, false)).toBe('Not answered')
  })
})

