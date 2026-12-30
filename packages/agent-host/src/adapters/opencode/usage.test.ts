import { describe, expect, it, vi } from 'vitest'
import { openCodeUsageReader, parseStats } from './usage.js'

const RECORDED = JSON.stringify({
  range: { from: 1798648380205, to: 1798648383841 },
  sessions: 28,
  subagents: 0,
  prompts: 126,
  steps: 140,
  tokens: { input: 257000, output: 2800, reasoning: 0, cache: { read: 462700, write: 0 } },
  cost: 12.5,
  tools: { mode: 'detail', totals: { calls: 1, succeeded: 1, failed: 0, unfinished: 0 }, usage: [] },
  activeDays: 1,
}, null, 2)

describe('the run of opencode stats is not cut at 15 s', () => {
  it('is given five minutes, as a database of a few thousand sessions takes longer than 15 s to read, and the asker still gets an answer at once', async () => {
    const asked: number[] = []
    const ask = openCodeUsageReader(
      (timeoutMs) => {
        asked.push(timeoutMs)
        return new Promise<string>(() => {})
      },
      () => 0,
    )
    vi.useFakeTimers()
    try {
      const answer = ask()
      await vi.advanceTimersByTimeAsync(3_000)
      expect(asked).toEqual([5 * 60_000])
      expect((await answer).totals).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('when the totals were read (asOf)', () => {
  it('stamps the totals with the time the read ended, and keeps that time while they are returned stale', async () => {
    let clock = 1_000
    const run = async () => {
      clock += 12_000
      return RECORDED
    }
    const ask = openCodeUsageReader(run, () => clock)
    const first = await ask({ settle: true })
    expect(first.totals?.asOf).toBe(13_000)
    clock += 5 * 60_000
    const stale = await ask()
    expect(stale.totals?.asOf).toBe(13_000)
  })

  it('is fresh for ten times as long as the run took (a minute at least), by the run time and not a fixed time', async () => {
    let clock = 0
    let runs = 0
    const took = 30_000
    const ask = openCodeUsageReader(async () => {
      runs++
      clock += took
      return RECORDED
    }, () => clock)
    await ask({ settle: true })
    clock += 200_000
    await ask()
    expect(runs).toBe(1)
    clock += 200_000
    expect((await ask()).provisional).toBe(true)
    await vi.waitFor(() => expect(runs).toBe(2))
  })

  it('is read again after the minute when the run was quick', async () => {
    let clock = 0
    let runs = 0
    const ask = openCodeUsageReader(async () => {
      runs++
      clock += 100
      return RECORDED
    }, () => clock)
    await ask({ settle: true })
    clock += 59_000
    await ask()
    expect(runs).toBe(1)
    clock += 2_000
    await ask()
    await vi.waitFor(() => expect(runs).toBe(2))
  })

  it('stamps nothing on output with no totals', async () => {
    const ask = openCodeUsageReader(async () => 'nothing here')
    expect(await ask({ settle: true })).toEqual({})
  })

  it('stands on the totals a former run kept across a restart, with their own time', async () => {
    const never = new Promise<string>(() => {})
    const kept = parseStats(RECORDED)
    const seed = { ...kept, totals: { ...kept.totals!, asOf: 42 } }
    const ask = openCodeUsageReader(() => never)
    expect((await ask({ seed })).totals?.asOf).toBe(42)
  })
})

describe("OpenCode's usage: local totals from `opencode stats` (#1623)", () => {
  it('reads what version 2.7.0 printed into totals, labelled as all time', () => {
    expect(parseStats(RECORDED)).toEqual({
      totals: {
        scope: 'all time',
        rows: [
          { id: 'sessions', label: 'Sessions', value: 28, unit: 'count' },
          { id: 'prompts', label: 'Prompts', value: 126, unit: 'count' },
          { id: 'input', label: 'Input', value: 257_000, unit: 'tokens' },
          { id: 'output', label: 'Output', value: 2_800, unit: 'tokens' },
          { id: 'cache-read', label: 'Cache read', value: 462_700, unit: 'tokens' },
          { id: 'cache-write', label: 'Cache write', value: 0, unit: 'tokens' },
          { id: 'cost', label: 'Cost', value: 12.5, unit: 'usd' },
        ],
      },
    })
  })

  it.each(['', 'Error: database is locked', '{"sessions":28}', RECORDED.replace('257000', '"257.0K"')])('gives no totals, rather than a wrong one, for %j', (out) => {
    expect(parseStats(out)).toEqual({})
  })
})
