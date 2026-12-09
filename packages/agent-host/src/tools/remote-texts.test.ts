import { describe, expect, it } from 'vitest'
import { acrossRefused, awayPhrase, notAsked } from './remote-texts.js'
import { awayFact, NOT_CONNECTED_PHRASE, NOT_REACHABLE, reachOf } from '../links/machine-reach.js'

/** How a call to another computer that did not go reads to an agent (`acrossRefused`) */
describe('a call to another computer that did not go', () => {
  // owner 12-05 Q2: a failure with no word for why answers with its cause as it is, not as the machine being away
  it('carries the cause of a failure that has no word for why', () => {
    expect(acrossRefused({ fact: 'failed', computer: 'Box', cause: "fatal: invalid reference: main." })).toBe("Box could not do it: fatal: invalid reference: main.")
    // Centralu's own refusals there reach the agent by their word, not the machine's sentence
    expect(acrossRefused({ fact: 'refused', computer: 'Box', why: 'quitting' })).toBe('Centralu on Box is restarting or quitting; try again once it is back.')
    expect(acrossRefused({ fact: 'refused', computer: 'Box', why: 'not_on_remote' })).toBe('that is not available for a project on Box yet: only for one on this computer.')
  })

  it('says a call with no answer in time, or whose link dropped, may or may not have been done', () => {
    expect(acrossRefused({ fact: 'no_answer', computer: 'Box', within: 30_000 })).toBe('Box did not answer within 30 seconds, so whether it was done there is not known.')
    expect(acrossRefused({ fact: 'no_answer', computer: 'Box', within: null })).toBe('Box did not answer in time, so whether it was done there is not known.')
    expect(acrossRefused({ fact: 'dropped', computer: 'Box' })).toBe('the link to Box dropped before it answered, so whether it was done there is not known.')
    // Turn reports are gone (design §9): ending a turn sends the parent nothing, so the refusal names no such remedy
    expect(acrossRefused({ fact: 'parent_unknown' })).toBe('your parent is on another computer that this one did not record.')
  })

  it('names a refusal by its word, and is away only for an away machine', () => {
    expect(acrossRefused({ fact: 'refused', computer: 'Box', why: 'session_not_found' })).not.toContain('could not do it')
    expect(acrossRefused({ fact: 'away', computer: 'Box' })).toContain('not reachable')
  })

  // A list or a search names each machine it could not ask with why, from the fact (a failure's cause, the attempt to connect it)
  it('names the machines a list or a search could not ask, each with why', () => {
    expect(awayPhrase({ fact: 'away', computer: 'Box', attempt: 'the attempt to connect it just now failed: ssh refused' })).toBe(
      'is not reachable right now; the attempt to connect it just now failed: ssh refused',
    )
    expect(awayPhrase({ fact: 'away', computer: 'Box', attempt: 'an attempt to connect it is still under way' })).toBe('is not reachable right now; an attempt to connect it is still under way')
    expect(awayPhrase({ fact: 'no_answer', computer: 'Box', within: 4000 })).toBe('could not be asked just now (did not answer within 4 seconds)')
    expect(awayPhrase({ fact: 'dropped', computer: 'Box' })).toBe('could not be asked just now (its link dropped before it answered)')
    expect(notAsked([{ fact: 'away', computer: 'Desk', waitsForPerson: true }, { fact: 'failed', computer: 'Box', cause: 'EACCES' }])).toBe(
      'Desk (not connected until the person connects it), Box (EACCES)',
    )
  })
})

/*
 * R5: one machine state, one fact. The window reads `MachineInfo.reach` (`reachOf`) and an agent's answer is worded from
 * `awayFact`; both take it from the same getters, so the agent is told the person must connect a machine exactly when the
 * screen offers Connect (core `machineProblem`), and an attempt's words exactly when the screen shows no such line
 */
describe("a machine's state, worded for the agent from the fact the window reads", () => {
  const states = [
    { what: 'connected', reachable: true, waitsForPerson: false, whyDown: null },
    { what: 'an attempt under way', reachable: false, waitsForPerson: false, whyDown: 'an attempt to connect it is still under way' },
    { what: 'away, Auto reconnect on', reachable: false, waitsForPerson: false, whyDown: null },
    { what: 'nothing here connects it', reachable: false, waitsForPerson: true, whyDown: null },
  ]
  it.each(states)('$what', (m) => {
    const reach = reachOf(m)
    if (reach.reachable) return expect(m.reachable).toBe(true)
    const said = awayFact({ name: 'Box', ...m })
    expect(said).toEqual({ fact: 'away', computer: 'Box', ...(reach.waitsForPerson ? { waitsForPerson: true } : {}), ...(reach.attempt ? { attempt: reach.attempt } : {}) })
    expect(awayPhrase(said)).toBe(reach.waitsForPerson ? NOT_CONNECTED_PHRASE : `is ${NOT_REACHABLE}${reach.attempt ? `; ${reach.attempt}` : ''}`)
  })
})
