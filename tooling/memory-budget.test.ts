import { describe, expect, it } from 'vitest'
import { blurredWhenSampled, budgetOf, changedOptions, MEMORY_BUDGET, medianOfRuns, notJudgedBecause, overBudget } from '../e2e/memory-budget.js'

const budgetRun = { steps: MEMORY_BUDGET.steps, runs: MEMORY_BUDGET.runs, viewport: MEMORY_BUDGET.viewport, blurred: true, changedOptions: [] }

describe('the memory budget', () => {
  it('holds settled steps to 400 MB and streaming ones to 700 MB, the median of three runs of one fixed step list (#2792)', () => {
    expect(MEMORY_BUDGET.mb).toEqual({ settled: 400, streaming: 700 })
    expect(MEMORY_BUDGET.steps).toEqual(['blank', 'long', 'scrolled', 'grid', 'switched', 'stream'])
    expect(MEMORY_BUDGET.runs).toBe(3)
    expect(MEMORY_BUDGET.viewport).toBe('1440x900')
  })

  it('judges only a run of the budget step list, run count and viewport with settled samples blurred and every measured option at its default, since the order of steps moves the numbers (#2792, #2894)', () => {
    expect(notJudgedBecause(budgetRun)).toBeNull()
    expect(notJudgedBecause({ ...budgetRun, steps: ['stream', 'blank', 'long', 'scrolled', 'grid', 'switched'] })).toBeNull()
    expect(notJudgedBecause({ ...budgetRun, changedOptions: ['quick', 'profile'] })).toContain('it set --quick, --profile')
    const defaults = { quick: false, dpr: '2', layers: false, profile: undefined, label: 'main', out: undefined }
    expect(changedOptions(defaults, { ...defaults, label: 'mine', out: 'report.json' })).toEqual([])
    expect(changedOptions(defaults, { ...defaults, quick: true, layers: true, profile: 'heavy' })).toEqual(['profile', 'quick', 'layers'])
    expect(notJudgedBecause({ ...budgetRun, steps: ['long', 'grid'] })).toContain('its steps are long,grid')
    expect(notJudgedBecause({ ...budgetRun, runs: 1 })).toContain('it made 1 run(s), not 3')
    expect(notJudgedBecause({ ...budgetRun, viewport: '1280x840' })).toContain('its viewport is 1280x840')
    expect(notJudgedBecause({ ...budgetRun, blurred: false })).toContain('kept the focus')
  })

  it('blurs every settled sample but the composer steps that measure focus, and keeps the GPU pool in streaming ones (#2894)', () => {
    expect(['long', 'scrolled', 'grid', 'switched', 'stream-settled'].map(blurredWhenSampled)).toEqual([true, true, true, true, true])
    expect(['blank', 'stream-60s', 'background-5m', 'composer-focused', 'composer-grid-blurred'].map(blurredWhenSampled)).toEqual([false, false, false, false, false])
  })

  it('takes each step at the median of its runs and names a step over its budget', () => {
    const run = (grid: number, stream: number) => [
      { step: 'blank', countedMB: 900 },
      { step: 'grid', countedMB: grid },
      { step: 'stream-60s', countedMB: stream },
    ]
    const medians = medianOfRuns([run(380, 650), run(436, 720), run(401, 690)])
    expect(medians).toEqual([
      { step: 'blank', countedMB: 900 },
      { step: 'grid', countedMB: 401 },
      { step: 'stream-60s', countedMB: 690 },
    ])
    expect(overBudget(medians)).toEqual(['grid: 401 MB, over the settled budget of 400 MB'])
    expect(medianOfRuns([run(300, 600), run(500, 700)])).toContainEqual({ step: 'grid', countedMB: 400 })
  })

  it('holds a step to the streaming budget only while sessions stream, and the empty page to none', () => {
    const kinds = Object.fromEntries(
      ['blank', 'shell', 'long', 'scrolled', 'grid', 'switched', 'stream-0s', 'stream-60s', 'stream-settled', 'background-5m', 'background-settled', 'revisit-round-2', 'appview-0s', 'appview-settled'].map((s) => [s, budgetOf(s)]),
    )
    expect(kinds).toEqual({
      blank: null,
      shell: 'settled',
      long: 'settled',
      scrolled: 'settled',
      grid: 'settled',
      switched: 'settled',
      'stream-0s': 'streaming',
      'stream-60s': 'streaming',
      'stream-settled': 'settled',
      'background-5m': 'streaming',
      'background-settled': 'settled',
      'revisit-round-2': 'streaming',
      'appview-0s': 'streaming',
      'appview-settled': 'settled',
    })
  })
})
