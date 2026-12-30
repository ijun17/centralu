import { describe, expect, it } from 'vitest'
import { readUsageFromAny, toSnapshot as claudeSnapshot, UNSUPPORTED } from './claude/usage.js'
import { toSnapshot as codexSnapshot } from './codex/usage.js'

describe('claude usage', () => {
  const RAW = {
    subscription_type: 'max',
    rate_limits_available: true,
    rate_limits: {
      extra_usage: { is_enabled: false, used_credits: null },
      limits: [
        { kind: 'session', group: 'session', percent: 8, resets_at: '2026-08-17T00:40:00Z', scope: null },
        { kind: 'weekly_all', group: 'weekly', percent: 15, resets_at: '2026-08-21T07:00:00Z', scope: null },
        {
          kind: 'weekly_scoped', group: 'weekly', percent: 6, resets_at: '2026-08-21T07:00:00Z',
          scope: { model: { id: 'claude-opus-5', display_name: 'Opus' } },
        },
      ],
    },
  }

  it('carries windows into our own shape', () => {
    const s = claudeSnapshot(RAW)
    expect(s.plan).toBe('max')
    expect(s.windows.map((w) => [w.id, w.label, w.percent])).toEqual([
      ['session', '5 hours', 8],
      ['weekly_all', 'Weekly', 15],
      ['weekly_scoped', 'Weekly (per model)', 6],
    ])
    expect(s.windows[2]!.scope).toBe('Opus')
  })

  it('Claude has no daily window — this is left empty (the UI collapses that row)', () => {
    expect(claudeSnapshot(RAW).daily).toEqual([])
  })

  it('does not read additional-billing information (only subscription limits are covered)', () => {
    const s = claudeSnapshot(RAW)
    expect(JSON.stringify(s)).not.toContain('credit')
  })

  it('does not break even when the response is empty', () => {
    expect(claudeSnapshot(undefined)).toEqual({ plan: null, windows: [], daily: [] })
    expect(claudeSnapshot({ rate_limits: null })).toMatchObject({ windows: [] })
  })

  it('clamps the percentage to 0-100', () => {
    const s = claudeSnapshot({ rate_limits: { limits: [{ kind: 'session', percent: 140 }] } })
    expect(s.windows[0]!.percent).toBe(100)
  })
})

describe('codex usage', () => {
  const RATE = {
    rateLimits: {
      planType: 'pro',
      primary: { usedPercent: 22, windowDurationMins: 10080, resetsAt: 1787198872 },
      secondary: null,
      credits: { hasCredits: false, balance: '0' },
    },
  }
  const USAGE = {
    summary: { lifetimeTokens: 17760550131 },
    dailyUsageBuckets: [
      { startDate: '2026-08-14', tokens: 201485509 },
      { startDate: '2026-08-15', tokens: 115640 },
      { startDate: '2026-08-16', tokens: 9005155 },
    ],
  }

  it('builds a human-readable name from the window length (minutes)', () => {
    const s = codexSnapshot(RATE, USAGE)
    expect(s.plan).toBe('pro')
    expect(s.windows).toHaveLength(1)
    expect(s.windows[0]).toMatchObject({ id: 'primary', label: '1w', percent: 22 })
    expect(s.windows[0]!.resetsAt).toMatch(/^\d{4}-/)
  })

  it('takes daily tokens as-is (unlike Claude, there is no aggregation needed)', () => {
    const s = codexSnapshot(RATE, USAGE)
    expect(s.daily).toEqual([
      { date: '2026-08-14', tokens: 201485509 },
      { date: '2026-08-15', tokens: 115640 },
      { date: '2026-08-16', tokens: 9005155 },
    ])
  })

  it('keeps the limit even when daily data cannot be fetched', () => {
    const s = codexSnapshot(RATE, null)
    expect(s.windows).toHaveLength(1)
    expect(s.daily).toEqual([])
  })

  describe('limit resets (#3478)', () => {
    const MAR_8 = 1804464000
    const credit = (expiresAt: number | null, status = 'available') => ({ id: 'c', resetType: 'codexRateLimits', status, grantedAt: 1, expiresAt, title: null, description: null })
    const resets = (rateLimitResetCredits: unknown) => codexSnapshot({ ...RATE, rateLimitResetCredits }, USAGE).limitResets

    it('carries the number left and the nearest expiry of those still available', () => {
      const credits = [credit(MAR_8 + 86_400), credit(null), credit(MAR_8), credit(MAR_8 - 86_400, 'redeemed')]
      expect(resets({ availableCount: 3, credits })).toEqual({ left: 3, nextExpiresAt: '2027-03-08T00:00:00.000Z' })
    })

    it('says none left, and no expiry when Codex gives no details or none expires', () => {
      expect(resets({ availableCount: 0, credits: [] })).toEqual({ left: 0, nextExpiresAt: null })
      expect(resets({ availableCount: 2, credits: null })).toEqual({ left: 2, nextExpiresAt: null })
      expect(resets({ availableCount: 1, credits: [credit(null)] })).toEqual({ left: 1, nextExpiresAt: null })
    })

    it('says nothing when Codex does not say how many, rather than none', () => {
      const said = [{ availableCount: 0 }, undefined, null, {}, { availableCount: null }, 'x'].map((raw) => resets(raw)?.left)
      expect(said).toEqual([0, undefined, undefined, undefined, undefined, undefined])
    })
  })

  it('does not break even when the response is empty', () => {
    expect(codexSnapshot(undefined, undefined)).toEqual({ plan: null, windows: [], daily: [] })
  })
})

describe('claude usage from several live sessions (#481)', () => {
  const KEY = 'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET'
  const answers = (percent: number) => ({ [KEY]: async () => ({ rate_limits: { limits: [{ kind: 'session', percent }] } }) })
  const fails = (msg: string) => ({ [KEY]: async () => Promise.reject(new Error(msg)) })
  const hangs = () => ({ [KEY]: () => new Promise(() => {}) })

  it('moves past a session that fails or does not answer in time', async () => {
    const lines: string[] = []
    const usage = await readUsageFromAny(
      [
        { query: hangs(), sessionId: 'a' },
        { query: fails('ending'), sessionId: 'b' },
        { query: answers(29), sessionId: 'c' },
      ],
      { timeoutMs: 20, log: (l) => lines.push(l) },
    )
    expect(usage.windows[0]?.percent).toBe(29)
    expect(lines).toEqual([
      '[usage] claude: session a could not read usage (1 of 3): The usage read did not finish within 20 milliseconds',
      '[usage] claude: session b could not read usage (2 of 3): ending',
    ])
  })

  it('throws the newest session\'s reason when none answers, and stops at an SDK without the call', async () => {
    const log = () => {}
    await expect(readUsageFromAny([{ query: fails('first'), sessionId: 'a' }, { query: fails('second'), sessionId: 'b' }], { log })).rejects.toThrow('first')
    const later = answers(1)
    const spy = later[KEY]
    let asked = false
    later[KEY] = async () => ((asked = true), spy())
    await expect(readUsageFromAny([{ query: {}, sessionId: 'a' }, { query: later, sessionId: 'b' }], { log })).rejects.toThrow(UNSUPPORTED)
    expect(asked).toBe(false)
  })
})
