import { describe, expect, it } from 'vitest'
import type { MailParty } from '@cc/protocol'
import { choicesLabel, mailStateLabel, taskStateLabel } from './mailLabels.js'

const party = (over: Partial<MailParty>): MailParty => ({ address: 'x', kind: 'session', sessionId: null, name: null, state: null, ...over })
const session = party({ kind: 'session', name: 'worker' })
const person = party({ kind: 'person', address: 'person' })

describe('a mail’s marks (design §8)', () => {
  it('says whose reply it waits on while its mark is up, Answered once a reply took it off, and nothing for a mail that needs none or was marked done', () => {
    expect(mailStateLabel({ needsReply: true, answered: false, to: person })).toBe('Waiting on you')
    expect(mailStateLabel({ needsReply: true, answered: false, to: session })).toBe('Needs a reply')
    expect(mailStateLabel({ needsReply: false, answered: true, to: person })).toBe('Answered')
    expect(mailStateLabel({ needsReply: false, answered: false, to: person })).toBe('')
  })
})

describe('a mail’s choices', () => {
  it('ask for a pick while open, then say what became of them', () => {
    expect(choicesLabel(false, false, true)).toBe('Choose one')
    expect(choicesLabel(true, true, false)).toBe('You chose')
    expect(choicesLabel(true, false, false)).toBe('Answered')
    expect(choicesLabel(false, false, false)).toBe('Not answered')
  })
})

describe('a task’s state', () => {
  it('words each state the host names, a question to the person as waiting on them, and a word a newer host wrote as it wrote it', () => {
    expect(taskStateLabel({ state: 'open', outcome: null, assignee: session })).toBe('Open')
    expect(taskStateLabel({ state: 'open', outcome: null, assignee: person })).toBe('Waiting on you')
    expect(taskStateLabel({ state: 'running', outcome: null, assignee: session })).toBe('Running')
    expect(taskStateLabel({ state: 'held', outcome: null, assignee: session })).toBe('Held')
    expect(taskStateLabel({ state: 'released', outcome: null, assignee: session })).toBe('Released')
    expect(taskStateLabel({ state: 'queued', outcome: null, assignee: session })).toBe('queued')
  })

  it('says Done when the work ended as work ends, and how it ended otherwise', () => {
    for (const outcome of ['answered', 'reported', 'done', null]) expect(taskStateLabel({ state: 'done', outcome, assignee: session })).toBe('Done')
    expect(taskStateLabel({ state: 'done', outcome: 'withdrawn', assignee: session })).toBe('Done (withdrawn)')
  })
})
