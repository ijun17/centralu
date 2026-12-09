import { describe, expect, it } from 'vitest'
import { errorKind, failureSentence, isNetworkFailure, planLimitResetAt } from './error-kind.js'

// The kind is all of an error's text another session's model reads (#1186); the rest is the tool's words
describe('the kind of an error', () => {
  it.each([
    ['API Error: 529 {"type":"overloaded_error"}', 'overloaded'],
    ['Service temporarily unavailable (503)', 'overloaded'],
    ["You've hit your usage limit · resets 3pm", 'usage limit'],
    ["Cursor's model refused the turn: Upgrade your plan to continue", 'usage limit'],
    ['429 rate_limit_error: too many requests', 'usage limit'],
    ['API Error: Connection refused (ECONNREFUSED)', 'network'],
    ['getaddrinfo ENOTFOUND api.anthropic.com', 'network'],
    ['the API refused the request', 'refused'],
    ['Permission denied', 'refused'],
    ['the process exited', 'other'],
    ['', 'other'],
  ])('%j is %s', (message, kind) => {
    expect(errorKind(message)).toBe(kind)
  })
})

describe('when a limit’s own words say it resets (#1415)', () => {
  // 2026-11-13 10:00 on this computer's clock
  const now = new Date(2026, 10, 13, 10, 0).getTime()
  const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo, d, h, mi).getTime()

  it("reads Codex's 429 (measured on 0.160.0) and Claude Code's limit end, on this computer's clock", () => {
    expect(planLimitResetAt("You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), or try again at 6:17 PM.", now)).toBe(at(2026, 10, 13, 18, 17))
    expect(planLimitResetAt("You've hit your session limit · resets 7:50pm", now)).toBe(at(2026, 10, 13, 19, 50))
    expect(planLimitResetAt("You've hit your session limit · resets 1am", now)).toBe(at(2026, 10, 14, 1))
    expect(planLimitResetAt('… try again at 12:05 AM.', now)).toBe(at(2026, 10, 14, 0, 5))
  })

  it('takes a later day when the words name it', () => {
    expect(planLimitResetAt("You've hit your usage limit. … or try again at Nov 17th, 2026 6:17 PM.", now)).toBe(at(2026, 10, 17, 18, 17))
  })

  it('says nothing when the words name no time, or one that is not a time', () => {
    expect(planLimitResetAt('Claude AI usage limit reached', now)).toBeUndefined()
    expect(planLimitResetAt('try again later', now)).toBeUndefined()
    expect(planLimitResetAt('resets 13:70pm', now)).toBeUndefined()
    // A 12-hour clock's hour only: "13pm" is no time, not 1 am
    expect(planLimitResetAt('try again at 13 PM.', now)).toBeUndefined()
    expect(planLimitResetAt('try again at 0:30 AM.', now)).toBeUndefined()
  })

  it('a stop inside the stated minute resets now, not tomorrow; a time an hour gone is the next day', () => {
    const later = new Date(2026, 10, 13, 18, 17, 20).getTime()
    expect(planLimitResetAt('… try again at 6:17 PM.', later)).toBe(at(2026, 10, 13, 18, 17))
    expect(planLimitResetAt('… try again at 5:17 PM.', later)).toBe(at(2026, 10, 14, 17, 17))
  })
})

// The message an ACP adapter raises when its process exits (adapters/acp/session.test.ts): the last words follow a marker
describe("a process's last words after its exit", () => {
  it('are not read as the turn\'s own failure', () => {
    const message = 'Fake exited (code 1). stderr: connection reset: fetch failed'
    expect(failureSentence(message)).toBe('Fake exited (code 1).')
    expect(isNetworkFailure(message)).toBe(false)
  })
})
