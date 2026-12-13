export type BudgetKind = 'settled' | 'streaming'
export type MemoryBudgets = Record<BudgetKind, number>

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

export function budgetOf(step: string): BudgetKind | null {
  if (step === 'blank') return null
  if (step.endsWith('-settled')) return 'settled'
  return /^(stream|background|revisit|appview)-/.test(step) ? 'streaming' : 'settled'
}
