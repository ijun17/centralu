import { describe, expect, it } from 'vitest'
import { acrossRefused, awayPhrase, notAsked } from './remote-texts.js'

/** How a call to another computer that did not go reads to an agent (`acrossRefused`) */
describe('a call to another computer that did not go', () => {
  // owner 12-05 Q2: a failure with no word for why answers with its cause as it is, not as the machine being away
  it('carries the cause of a failure that has no word for why', () => {
    expect(acrossRefused({ fact: 'failed', computer: 'Box', cause: "fatal: invalid reference: main." })).toBe("Box could not do it: fatal: invalid reference: main.")
    // Centralu's own refusals there reach the agent by their word, not the machine's sentence
    expect(acrossRefused({ fact: 'refused', computer: 'Box', why: 'quitting' })).toBe('Centralu on Box is restarting or quitting; try again once it is back.')
    expect(acrossRefused({ fact: 'refused', computer: 'Box', why: 'not_on_remote' })).toBe('that is not available for a project on Box yet: only for one on this computer.')
  })

  it('names a refusal by its word, and is away only for an away machine', () => {
    expect(acrossRefused({ fact: 'refused', computer: 'Box', why: 'session_not_found' })).not.toContain('could not do it')
    expect(acrossRefused({ fact: 'away', computer: 'Box' })).toContain('not reachable')
  })

  // A list or a search names each machine it could not ask with why, from the fact (a failure's cause, the attempt to connect it)
  it('names the machines a list or a search could not ask, each with why', () => {
    expect(awayPhrase({ fact: 'away', computer: 'Box', attempt: 'ssh refused' })).toBe('is not reachable right now; ssh refused')
    expect(awayPhrase({ fact: 'failed', computer: 'Box', cause: 'did not answer within 4 seconds' })).toBe('could not be asked just now (did not answer within 4 seconds)')
    expect(notAsked([{ fact: 'away', computer: 'Desk', waitsForPerson: true }, { fact: 'failed', computer: 'Box', cause: 'EACCES' }])).toBe(
      'Desk (not connected until the person connects it), Box (EACCES)',
    )
  })
})
