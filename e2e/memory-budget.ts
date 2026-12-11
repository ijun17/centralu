/**
 * The memory budget `pnpm perf:memory` holds each step to (#2792): docs/ux-metrics.md "Memory budget" is the one place its
 * numbers are, read from the section's table, so changing a budget is changing the document.
 */

export type BudgetKind = 'settled' | 'streaming'
export type MemoryBudgets = Record<BudgetKind, number>

/** The two budgets in MB, from the `| settled | 400 |` and `| streaming | … |` rows under "## Memory budget" */
export function memoryBudgets(doc: string): MemoryBudgets {
  const section = /^## Memory budget\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(doc)?.[1]
  if (!section) throw new Error('docs/ux-metrics.md has no "## Memory budget" section')
  const row = (kind: BudgetKind) => {
    const m = new RegExp(`^\\| ${kind} \\| (\\d+) \\|`, 'm').exec(section)
    if (!m) throw new Error(`docs/ux-metrics.md "Memory budget" has no "| ${kind} | <MB> |" row`)
    return Number(m[1])
  }
  return { settled: row('settled'), streaming: row('streaming') }
}

/**
 * Which budget a step is held to: a sample taken while sessions stream (`stream-60s`, `background-5m`, `revisit-round-2`,
 * `appview-round-1`) the streaming one, the same step once the streams have stopped (`*-settled`) and every step without
 * a stream the settled one. `blank`, the engine without the app, none.
 */
export function budgetOf(step: string): BudgetKind | null {
  if (step === 'blank') return null
  if (step.endsWith('-settled')) return 'settled'
  return /^(stream|background|revisit|appview)-/.test(step) ? 'streaming' : 'settled'
}
