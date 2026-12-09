/**
 * docs/generated/module-graph.md is the imports and the module rules' findings as they are, and no row of it grows past
 * main's (docs/architecture.md §2): the measure the plan's checkpoint reviews read for "the coupling went down".
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DOC, cruiseHost, grownRows, mainDoc, renderModuleGraph } from './module-graph.js'
import { MAP } from './modules.js'
import { SLOW } from './test-timing.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

describe('docs/generated/module-graph.md', () => {
  const committed = readFileSync(`${ROOT}${DOC}`, 'utf8')

  it('is what the code imports (run `pnpm docs:modules` after a change)', async () => {
    expect(committed).toBe(renderModuleGraph(MAP, await cruiseHost()))
  }, 60_000 * SLOW)

  it("has no row past main's", () => {
    expect(grownRows(mainDoc() ?? committed, committed)).toEqual([])
  })
})

describe('grownRows', () => {
  const doc = (imports: string, cycles: string) => `# t\n\n## Imports\n\n| From | To | Imports |\n|---|---|---|\n${imports}\n\n## Cycles\n\n${cycles}\n`
  const main = doc('| a | b | 3 |\n| b | c | 1 |', '| a | b | 3 |')

  it('names a row that grew and a row main does not have, by section', () => {
    expect(grownRows(main, doc('| a | b | 4 |\n| b | c | 1 |', '| a | b | 3 |\n| b | a | 1 |'))).toEqual(['Imports: a | b: 4 (main: 3)', 'Cycles: b | a: 1 (main: 0)'])
  })

  it('lets a row shrink or go', () => {
    expect(grownRows(main, doc('| a | b | 2 |', 'None.'))).toEqual([])
  })
})
