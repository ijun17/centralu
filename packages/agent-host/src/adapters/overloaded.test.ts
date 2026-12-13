import { describe, expect, it } from 'vitest'
import { RATE_LIMITED, retryLaterReason, SERVER_OVERLOADED } from './overloaded.js'

describe('which failed turns are held and retried after a wait (#1693, #2543)', () => {
  it('Codex\'s "serverOverloaded", as a bare string or as a key of its error object, is an overloaded turn the same request clears', () => {
    expect(retryLaterReason('serverOverloaded')).toBe(SERVER_OVERLOADED)
    expect(retryLaterReason({ serverOverloaded: {} })).toBe(SERVER_OVERLOADED)
  })

  it('a turn Codex gave up after answers of HTTP 429 is rate limited, and one that failed with another status is neither retried nor mistaken for it', () => {
    expect(retryLaterReason({ responseTooManyFailedAttempts: { httpStatusCode: 429 } })).toBe(RATE_LIMITED)
    expect(retryLaterReason({ responseTooManyFailedAttempts: { httpStatusCode: 500 } })).toBeNull()
  })

  it('the account usage limit and every other kind of error are not retried: the same request would be refused again', () => {
    expect(retryLaterReason({ usageLimitExceeded: {} })).toBeNull()
    expect(retryLaterReason('usageLimitExceeded')).toBeNull()
    expect(retryLaterReason(null)).toBeNull()
    expect(retryLaterReason(undefined)).toBeNull()
  })
})
