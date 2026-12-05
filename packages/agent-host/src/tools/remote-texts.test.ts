import { describe, expect, it } from 'vitest'
import { acrossRefused } from './remote-texts.js'

/** How a call to another computer that did not go reads to an agent (`acrossRefused`) */
describe('a call to another computer that did not go', () => {
  // owner 12-05 Q2: a failure with no word for why answers with its cause as it is, not as the machine being away
  it('carries the cause of a failure that has no word for why', () => {
    expect(acrossRefused({ fact: 'failed', computer: 'Box', cause: "fatal: invalid reference: main." })).toBe("Box could not do it: fatal: invalid reference: main.")
  })

  it('names a refusal by its word, and is away only for an away machine', () => {
    expect(acrossRefused({ fact: 'refused', computer: 'Box', why: 'session_not_found' })).not.toContain('could not do it')
    expect(acrossRefused({ fact: 'away', computer: 'Box' })).toContain('not reachable')
  })
})
