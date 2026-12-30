import { describe, expect, it } from 'vitest'
import type { UsageHistoryReadings, UsageProvider, UsageWindow } from '@cc/protocol'
import { barWindow, limitResetsText, usageTone, barSeries, weeklyWindow, snapshotBarWindow, providerReasons } from './weekly.js'

const w = (over: Partial<UsageWindow>): UsageWindow => ({
  id: 'x', label: 'x', percent: 0, resetsAt: null, scope: null, ...over,
})

describe('weeklyWindow', () => {
  it('claude: picks weekly_all (even if the 5-hour window comes first)', () => {
    const picked = weeklyWindow([w({ id: 'session', label: '5 hours' }), w({ id: 'weekly_all', label: 'Weekly' })])
    expect(picked?.id).toBe('weekly_all')
  })

  it('codex: the name is the window length — picks 1w', () => {
    const picked = weeklyWindow([w({ id: 'primary', label: '5h' }), w({ id: 'secondary', label: '1w' })])
    expect(picked?.id).toBe('secondary')
  })

  it('with several weekly windows, whichever wall comes first — puts forward the fullest one', () => {
    const picked = weeklyWindow([
      w({ id: 'weekly_all', label: 'Weekly', percent: 74 }),
      w({ id: 'weekly_scoped', label: 'Weekly (per model)', scope: 'Opus', percent: 95 }),
    ])
    expect(picked?.id).toBe('weekly_scoped')
  })

  it('if the account weekly is fuller, picks that — the rule is the number, not the model', () => {
    const picked = weeklyWindow([
      w({ id: 'weekly_all', label: 'Weekly', percent: 88 }),
      w({ id: 'weekly_scoped', label: 'Weekly (per model)', scope: 'Opus', percent: 12 }),
    ])
    expect(picked?.id).toBe('weekly_all')
  })

  it('null when nothing counts as weekly — drawing any window would make the donut lie', () => {
    expect(weeklyWindow([w({ id: 'session', label: '5 hours' })])).toBeNull()
    expect(weeklyWindow([])).toBeNull()
  })
})

describe('usageTone', () => {
  it('the fuller it is, the brighter — pure white from 90% on', () => {
    expect(usageTone(10)).toBe('text-ink-muted')
    expect(usageTone(70)).toBe('text-ink')
    expect(usageTone(93)).toBe('text-ink-signal')
  })
})

describe('barSeries', () => {
  const series = (window: string, label: string, percent: number[], over: Partial<UsageHistoryReadings> = {}): UsageHistoryReadings => ({
    tool: 'claude', account: 'a', window, label, scope: null,
    points: percent.map((p, i) => ({ at: new Date(Date.UTC(2026, 9, 12, i)).toISOString(), percent: p, resetsAt: null })), ...over,
  })

  it('draws the weekly window, not the 5-hour one', () => {
    expect(barSeries([series('session', '5 hours', [10, 90]), series('weekly_all', 'Weekly', [20, 30])])?.window).toBe('weekly_all')
  })

  it('takes the fullest weekly window, as the donut does', () => {
    const picked = barSeries([series('weekly_all', 'Weekly', [74]), series('weekly_scoped', 'Weekly', [95], { scope: 'Opus' })])
    expect(picked?.window).toBe('weekly_scoped')
  })

  it('follows the account read most recently, and is null without any reading', () => {
    const old = series('weekly_all', 'Weekly', [99], { account: 'old', points: [{ at: '2026-09-01T00:00:00.000Z', percent: 99, resetsAt: null }] })
    expect(barSeries([old, series('weekly_all', 'Weekly', [5])])?.account).toBe('a')
    expect(barSeries([])).toBeNull()
  })

  it("draws the tool's one window when it has no weekly one, as the donut does (#2459)", () => {
    expect(barSeries([series('included', 'Included', [5])])?.window).toBe('included')
  })
})

describe('barWindow: the window the top-bar donut draws (#2459)', () => {
  const MONTH_END = '2026-12-24T00:00:00.000Z'

  it('is the weekly window when there is one, whatever resets later', () => {
    const picked = barWindow([w({ id: 'cycle', label: 'Included', resetsAt: MONTH_END }), w({ id: 'secondary', label: '1w', resetsAt: '2026-11-29T00:00:00.000Z' })])
    expect(picked?.id).toBe('secondary')
  })

  it("is the tool's only window when it is not weekly, so a monthly plan is not drawn unknown", () => {
    expect(barWindow([w({ id: 'included', label: 'Included', resetsAt: MONTH_END })])?.id).toBe('included')
  })

  it('is the one that resets last among windows that are not weekly; the first listed among equals or with no reset said', () => {
    expect(barWindow([w({ id: 'session', label: '5h', resetsAt: '2026-11-22T15:00:00.000Z' }), w({ id: 'day', label: '1d', resetsAt: '2026-11-23T00:00:00.000Z' })])?.id).toBe('day')
    expect(barWindow([w({ id: 'included', label: 'Included', resetsAt: MONTH_END }), w({ id: 'auto', label: 'Auto', resetsAt: MONTH_END })])?.id).toBe('included')
    expect(barWindow([w({ id: 'a', label: 'A' }), w({ id: 'b', label: 'B' })])?.id).toBe('a')
    expect(barWindow([w({ id: 'a', label: 'A' }), w({ id: 'b', label: 'B', resetsAt: MONTH_END })])?.id).toBe('b')
    expect(barWindow([w({ id: 'a', label: 'A', resetsAt: MONTH_END }), w({ id: 'b', label: 'B' })])?.id).toBe('a')
  })

  it('multi-model weekly windows: prefers a weekly window marked primary by the adapter', () => {
    const multiWindows = [
      w({ id: 'family-a:weekly', label: 'Weekly', scope: 'Family A', percent: 20, resetsAt: '2026-11-29T00:00:00.000Z', primary: true }),
      w({ id: 'family-a:five-hour', label: 'Five Hour', scope: 'Family A', percent: 90, resetsAt: '2026-11-22T15:00:00.000Z' }),
      w({ id: 'family-b:weekly', label: 'Weekly', scope: 'Family B', percent: 85, resetsAt: '2026-12-01T00:00:00.000Z' }),
      w({ id: 'family-b:five-hour', label: 'Five Hour', scope: 'Family B', percent: 50, resetsAt: '2026-11-22T15:00:00.000Z' }),
    ]
    expect(weeklyWindow(multiWindows)?.id).toBe('family-a:weekly')
    expect(barWindow(multiWindows)?.id).toBe('family-a:weekly')
  })

  it('matches scoped weekly labels such as "<Model> Weekly"', () => {
    const windows = [
      w({ id: 'model-x:model-x-weekly', label: 'Model X Weekly', scope: 'Model X', percent: 40, resetsAt: '2026-11-29T00:00:00.000Z' }),
    ]
    expect(weeklyWindow(windows)?.id).toBe('model-x:model-x-weekly')
  })

  it('multi-model weekly history: tracks preferredWindowId when provided to barSeries', () => {
    const multiSeries = [
      {
        tool: 'antigravity' as const,
        account: 'a',
        window: 'family-a:weekly',
        label: 'Weekly',
        scope: 'Family A',
        points: [{ at: '2026-11-22T00:00:00.000Z', percent: 25, resetsAt: '2026-11-29T00:00:00.000Z' }],
      },
      {
        tool: 'antigravity' as const,
        account: 'a',
        window: 'family-b:weekly',
        label: 'Weekly',
        scope: 'Family B',
        points: [{ at: '2026-11-22T00:00:00.000Z', percent: 95, resetsAt: '2026-12-01T00:00:00.000Z' }],
      },
    ]
    expect(barSeries(multiSeries, 'family-a:weekly')?.window).toBe('family-a:weekly')
    expect(barSeries(multiSeries)?.window).toBe('family-b:weekly')
  })

  it('is null with no window: the donut stays unknown', () => {
    expect(barWindow([])).toBeNull()
  })
})

describe("snapshotBarWindow: the tool's own window, else its most constraining provider's (#2462)", () => {
  const p = (id: string, windows: UsageWindow[], reason?: string): UsageProvider => ({ id, label: id, plan: null, windows, ...(reason ? { reason } : {}) })

  it("is the tool's own bar window when it has one, whatever its providers say", () => {
    const own = w({ id: 'weekly_all', label: 'Weekly', percent: 10 })
    expect(snapshotBarWindow({ windows: [own], providers: [p('copilot', [w({ id: 'premium', percent: 99 })])] })).toEqual({ window: own, provider: null })
  })

  it("is the highest percent among each provider's bar window, named with that provider", () => {
    const chatGpt = p('openai', [w({ id: 'primary', label: '5h', percent: 95 }), w({ id: 'secondary', label: '1w', percent: 20 })])
    const copilot = p('github-copilot', [w({ id: 'premium', label: 'Premium requests', percent: 73 })])
    expect(snapshotBarWindow({ windows: [], providers: [chatGpt, copilot] })).toMatchObject({ window: { id: 'premium' }, provider: { id: 'github-copilot' } })
    expect(snapshotBarWindow({ windows: [], providers: [copilot, p('openai', [w({ id: 'secondary', label: '1w', percent: 80 })])] })?.provider?.id).toBe('openai')
  })

  it('is the first listed among equals, and skips a provider with no window', () => {
    const a = p('a', [w({ id: 'x', percent: 50 })])
    const b = p('b', [w({ id: 'y', percent: 50 })])
    expect(snapshotBarWindow({ windows: [], providers: [p('none', [], 'failed'), a, b] })?.provider?.id).toBe('a')
  })

  it('is null with no window anywhere, or no providers', () => {
    expect(snapshotBarWindow({ windows: [], providers: [p('a', [], 'failed')] })).toBeNull()
    expect(snapshotBarWindow({ windows: [] })).toBeNull()
  })
})

describe("a snapshot's providers (#2462)", () => {
  const p = (id: string, reason?: string): UsageProvider => ({ id, label: id, plan: null, windows: [], ...(reason ? { reason } : {}) })

  it('lists the providers that could not be read, with why, unless the tool is signed out', () => {
    const usage = { providers: [p('a'), p('b', 'Sign in again')] }
    expect(providerReasons(usage)).toEqual([{ id: 'b', reason: 'Sign in again' }])
    expect(providerReasons(usage, true)).toEqual([])
    expect(providerReasons({})).toEqual([])
    expect(providerReasons(null)).toEqual([])
  })
})

describe('limitResetsText (#3478)', () => {
  const now = new Date(2026, 11, 30, 12).getTime()
  const text = (left: number, expires?: Date) => limitResetsText({ left, nextExpiresAt: expires?.toISOString() ?? null }, now)

  it('says how many are left and when the next one expires', () => {
    expect(text(2, new Date(2026, 11, 31, 9))).toBe('2 limit resets left · next expires Dec 31')
    expect(text(1, new Date(2027, 2, 8, 9))).toBe('1 limit reset left · expires Mar 8, 2027')
    expect(text(3)).toBe('3 limit resets left')
  })

  it('says so when none is left', () => {
    expect(text(0)).toBe('No limit resets left')
  })
})
