import { describe, expect, it } from 'vitest'
import { resetInWords } from './usage-limit.js'

describe('when a limit’s own words say it resets (#1415)', () => {
  const now = new Date(2026, 10, 13, 10, 0).getTime()
  const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo, d, h, mi).getTime()

  it("reads Codex's 429 (measured on 0.160.0) and Claude Code's limit end, on this computer's clock", () => {
    expect(resetInWords("You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), or try again at 6:17 PM.", now)).toBe(at(2026, 10, 13, 18, 17))
    expect(resetInWords("You've hit your session limit · resets 7:50pm", now)).toBe(at(2026, 10, 13, 19, 50))
    expect(resetInWords("You've hit your session limit · resets 1am", now)).toBe(at(2026, 10, 14, 1))
    expect(resetInWords('… try again at 12:05 AM.', now)).toBe(at(2026, 10, 14, 0, 5))
  })

  it('takes a later day when the words name it', () => {
    expect(resetInWords("You've hit your usage limit. … or try again at Nov 17th, 2026 6:17 PM.", now)).toBe(at(2026, 10, 17, 18, 17))
  })

  it('says nothing when the words name no time, or one that is not a time', () => {
    expect(resetInWords('Claude AI usage limit reached', now)).toBeUndefined()
    expect(resetInWords('try again later', now)).toBeUndefined()
    expect(resetInWords('resets 13:70pm', now)).toBeUndefined()
    expect(resetInWords('try again at 13 PM.', now)).toBeUndefined()
    expect(resetInWords('try again at 0:30 AM.', now)).toBeUndefined()
  })

  it('a stop inside the stated minute resets now, not tomorrow; a time an hour gone is the next day', () => {
    const later = new Date(2026, 10, 13, 18, 17, 20).getTime()
    expect(resetInWords('… try again at 6:17 PM.', later)).toBe(at(2026, 10, 13, 18, 17))
    expect(resetInWords('… try again at 5:17 PM.', later)).toBe(at(2026, 10, 14, 17, 17))
  })

  it.each([
    ['5-hour usage limit reached. Resets in 3 hours.', 3 * 60],
    ['Subscription quota exceeded. Retry in 3 hours.', 3 * 60],
    ['Quota exceeded. Please retry in 13h22m5.2s.', 13 * 60 + 22],
    ['Try again in 2 days 4 hours 5 minutes.', (2 * 24 + 4) * 60 + 5],
    ['Retry after 90 minutes', 90],
    ['Please retry in 41s.', undefined],
    ['Resets in 5 months', undefined],
    ['Used up in 3 hours', undefined],
  ])('reads a wait: %j', (words, minutes) => {
    expect(resetInWords(words, now)).toBe(minutes === undefined ? undefined : now + minutes * 60_000)
  })
})
