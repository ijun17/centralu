import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { budgetOf, memoryBudgets } from '../e2e/memory-budget.js'

// The memory budget pnpm perf:memory holds each step to (#2792): read from docs/ux-metrics.md, the one place its numbers are
describe('the memory budget', () => {
  it("reads both budgets from docs/ux-metrics.md's own section", () => {
    const b = memoryBudgets(readFileSync(new URL('../docs/ux-metrics.md', import.meta.url), 'utf8'))
    expect(b.settled).toBe(400)
    expect(b.streaming).toBeGreaterThan(b.settled)
  })

  it('reads the rows under its heading only, and says what is missing', () => {
    const doc = (body: string) => `# Doc\n\n## Other\n\n| settled | 1 |\n\n## Memory budget\n\n${body}\n## After\n\n| streaming | 2 |\n`
    expect(memoryBudgets(doc('| Budget | MB |\n|---|---:|\n| settled | 400 |\n| streaming | 700 |\n'))).toEqual({ settled: 400, streaming: 700 })
    expect(() => memoryBudgets(doc('| settled | 400 |\n'))).toThrow('"| streaming | <MB> |"')
    expect(() => memoryBudgets('# Doc\n\n| settled | 400 |\n| streaming | 700 |\n')).toThrow('no "## Memory budget" section')
    // The last section of a document ends with it
    expect(memoryBudgets('## Memory budget\n\n| settled | 3 |\n| streaming | 4 |').streaming).toBe(4)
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
