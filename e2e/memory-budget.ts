export type BudgetKind = 'settled' | 'streaming'

export const MEMORY_BUDGET = {
  mb: { settled: 400, streaming: 700 },
  steps: ['blank', 'long', 'scrolled', 'grid', 'switched', 'stream'],
  runs: 3,
  viewport: '1440x900',
} as const

export type RunShape = {
  steps: readonly string[]
  runs: number
  viewport: string
  blurred: boolean
  changedOptions: readonly string[]
}
export type Counted = { step: string; countedMB: number }

export const MEASURED_OPTIONS = [
  'profile',
  'store',
  'quick',
  'stream-minutes',
  'stream-parts',
  'turn-steps',
  'dpr',
  'reduced-motion',
  'freeze-animations',
  'css',
  'host',
  'layers',
] as const

export function changedOptions(
  defaults: Readonly<Record<string, unknown>>,
  values: Readonly<Record<string, unknown>>,
): string[] {
  return MEASURED_OPTIONS.filter((name) => values[name] !== defaults[name])
}

export function budgetOf(step: string): BudgetKind | null {
  if (step === 'blank') return null
  if (step.endsWith('-settled')) return 'settled'
  return /^(stream|background|revisit|appview)-/.test(step) ? 'streaming' : 'settled'
}

export function blurredWhenSampled(step: string): boolean {
  return budgetOf(step) === 'settled' && !step.startsWith('composer')
}

export function notJudgedBecause(run: RunShape): string | null {
  const why = [
    [...run.steps].sort().join(',') === [...MEMORY_BUDGET.steps].sort().join(',')
      ? null
      : `its steps are ${run.steps.join(',')}, not ${MEMORY_BUDGET.steps.join(',')}`,
    run.runs === MEMORY_BUDGET.runs ? null : `it made ${run.runs} run(s), not ${MEMORY_BUDGET.runs}`,
    run.viewport === MEMORY_BUDGET.viewport
      ? null
      : `its viewport is ${run.viewport}, not ${MEMORY_BUDGET.viewport}`,
    run.blurred ? null : 'its settled samples kept the focus (--no-blur)',
    run.changedOptions.length === 0
      ? null
      : `it set ${run.changedOptions.map((o) => `--${o}`).join(', ')}, which change what is measured`,
  ].filter((w) => w !== null)
  return why.length > 0 ? why.join('; ') : null
}

export function medianOfRuns(runs: readonly (readonly Counted[])[]): Counted[] {
  const steps = [...new Set(runs.flatMap((r) => r.map((s) => s.step)))]
  return steps.map((step) => {
    const values = runs
      .flatMap((r) => r.filter((s) => s.step === step).map((s) => s.countedMB))
      .sort((a, b) => a - b)
    const middle = Math.floor(values.length / 2)
    const median =
      values.length % 2 === 1 ? values[middle] : ((values[middle - 1] ?? 0) + (values[middle] ?? 0)) / 2
    return { step, countedMB: median ?? 0 }
  })
}

export function overBudget(samples: readonly Counted[]): string[] {
  return samples.flatMap((s) => {
    const kind = budgetOf(s.step)
    return kind !== null && s.countedMB > MEMORY_BUDGET.mb[kind]
      ? [`${s.step}: ${s.countedMB} MB, over the ${kind} budget of ${MEMORY_BUDGET.mb[kind]} MB`]
      : []
  })
}
