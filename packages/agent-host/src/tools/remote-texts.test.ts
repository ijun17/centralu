import { PROTOCOL_VERSION } from '@cc/protocol'
import { describe, expect, it } from 'vitest'
import { acrossRefused, notAsked } from './remote-texts.js'
import { awayFact, awayPhrase, awayRefusal, awaySentence, NOT_REACHABLE } from '../links/machine-reach.js'
import { compareVersions } from '../links/versions.js'

describe('a call to another computer that did not go', () => {
  it('carries the cause of a failure that has no word for why', () => {
    expect(acrossRefused({ fact: 'failed', computer: 'Box', cause: "fatal: invalid reference: main." })).toBe("Box could not do it: fatal: invalid reference: main.")
    expect(acrossRefused({ fact: 'refused', computer: 'Box', why: 'quitting' })).toBe('Centralu on Box is restarting or quitting; try again once it is back.')
    expect(acrossRefused({ fact: 'refused', computer: 'Box', why: 'not_on_remote' })).toBe('that is not available for a project on Box yet: only for one on this computer.')
  })

  it('says a call with no answer in time, or whose link dropped, may or may not have been done', () => {
    expect(acrossRefused({ fact: 'no_answer', computer: 'Box', within: 30_000 })).toBe('Box did not answer within 30 seconds, so whether it was done there is not known.')
    expect(acrossRefused({ fact: 'no_answer', computer: 'Box', within: null })).toBe('Box did not answer in time, so whether it was done there is not known.')
    expect(acrossRefused({ fact: 'dropped', computer: 'Box' })).toBe('the link to Box dropped before it answered, so whether it was done there is not known.')
    expect(acrossRefused({ fact: 'parent_unknown' })).toBe('your parent is on another computer that this one did not record.')
  })

  it('names a refusal by its word, and is away only for an away machine', () => {
    expect(acrossRefused({ fact: 'refused', computer: 'Box', why: 'session_not_found' })).not.toContain('could not do it')
    expect(acrossRefused({ fact: 'away', computer: 'Box' })).toContain('not reachable')
  })

  it('names the machines a list or a search could not ask, each with why', () => {
    expect(awayPhrase({ fact: 'away', computer: 'Box', attempt: 'the attempt to connect it just now failed: ssh refused' })).toBe(
      'is not reachable right now; the attempt to connect it just now failed: ssh refused',
    )
    expect(awayPhrase({ fact: 'away', computer: 'Box', attempt: 'an attempt to connect it is still under way' })).toBe('is not reachable right now; an attempt to connect it is still under way')
    expect(awayPhrase({ fact: 'no_answer', computer: 'Box', within: 4000 })).toBe('could not be asked just now (did not answer within 4 seconds)')
    expect(awayPhrase({ fact: 'dropped', computer: 'Box' })).toBe('could not be asked just now (its link dropped before it answered)')
    expect(awayRefusal('Box', { fact: 'no_answer', computer: 'Box', within: 4000 }, 'nothing was started there')).toMatch(/, so nothing was started there\. Try again in a moment\.$/)
    expect(awayRefusal('Box', { fact: 'dropped', computer: 'Box' }, 'nothing was started there')).toMatch(/, so nothing was started there\. Try again once its link is back\.$/)
    expect(notAsked([{ fact: 'away', computer: 'Desk', waitsForPerson: true }, { fact: 'failed', computer: 'Box', cause: 'EACCES' }])).toBe(
      'Desk (not connected until the person connects it), Box (EACCES)',
    )
  })
})

describe("a machine's state, worded for the agent from the fact the window reads", () => {
  const states = [
    { what: 'an attempt under way', down: { attempt: 'an attempt to connect it is still under way' }, phrase: `is ${NOT_REACHABLE}; an attempt to connect it is still under way` },
    { what: 'away, Auto reconnect on', down: {}, phrase: `is ${NOT_REACHABLE}` },
    { what: 'nothing here connects it', down: { waitsForPerson: true as const }, phrase: 'is not connected, and nothing here connects it by itself; ask the person to connect it (Settings, Machines, Connect)' },
  ]
  it.each(states)('$what', ({ down, phrase }) => {
    const said = awayFact({ name: 'Box', down })
    expect(said).toEqual({ fact: 'away', computer: 'Box', ...down })
    expect(awayPhrase(said)).toBe(phrase)
  })

  it.each([
    { protocolVersion: PROTOCOL_VERSION, too: 'too old', ask: 'it (Settings, Machines)', again: 'it is', where: 'it in Settings → Machines' },
    { protocolVersion: PROTOCOL_VERSION + 1, too: 'too new', ask: 'this computer', again: 'this computer is', where: 'this computer' },
  ])('a link held at its versions names the version there and who is to be updated, never a link that comes back: $too (#3336)', ({ protocolVersion, too, ask, again, where }) => {
    const versions = compareVersions({ version: '0.1.0-beta.129', protocolVersion: PROTOCOL_VERSION, dev: false }, { version: '0.1.0-beta.114', protocolVersion, dev: false })
    const m = { name: 'Box', down: { versions } }
    const said = awayFact(m)
    const phrase = `runs Centralu 0.1.0-beta.114, ${too} for this computer; ask the person to update ${ask}`
    expect(acrossRefused(said)).toBe(`Box ${phrase}.`)
    expect(awayRefusal('Box', said, 'nothing was started there')).toBe(`Box ${phrase}, so nothing was started there. Try again once ${again} updated.`)
    expect(notAsked([said])).toBe(`Box (runs Centralu 0.1.0-beta.114, ${too} for this computer)`)
    expect(awaySentence(m, false)).toBe(`Box ${phrase}, then try again`)
    expect(awaySentence(m, true)).toBe(`Box runs Centralu 0.1.0-beta.114, which is ${too} for this computer. Update ${where}, then try again.`)
  })
})
