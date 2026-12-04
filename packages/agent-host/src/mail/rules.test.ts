import { describe, expect, it } from 'vitest'
import { WARNING_TEXT, refusalReason, refuse } from './rules.js'

describe('a refusal (the protocol’s `refused`)', () => {
  it('is an error with the code `refused`, not worth a retry, and a reason the caller can act on', () => {
    const e = refuse('not_participant', 'S3 is not in that thread', { thread: 't1' })
    expect(e).toMatchObject({ message: 'S3 is not in that thread', code: 'refused', retryable: false, data: { reason: 'not_participant', thread: 't1' } })
    expect(refusalReason(e)).toBe('not_participant')
    // And it is told from an error that is not one, and from a reason this build does not have
    expect(refusalReason(new Error('boom'))).toBeUndefined()
    expect(refusalReason(null)).toBeUndefined()
    expect(refusalReason(Object.assign(new Error('x'), { data: { reason: 'something_new' } }))).toBeUndefined()
    expect(refusalReason(Object.assign(new Error('x'), { code: 'internal', data: { reason: 'not_participant' } }))).toBe('not_participant')
  })
})

describe("Centralu's words to the person", () => {
  it('warns the person in plain words, saying that nothing was stopped (#2014)', () => {
    expect(WARNING_TEXT.pair('alpha', 'beta', 21)).toBe(
      'alpha and beta started 21 turns of each other by mail in the last hour, with no word from you. Their mail still goes: write to either, or stop one, if they are going round in circles.',
    )
    expect(WARNING_TEXT.host(121)).toBe('Mail between sessions started 121 turns on this computer in the last hour. It still goes: look at the busy sessions if that is more than you expect.')
  })
})
