import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DOC, cruiseHost, mainDoc, renderModuleGraph, rowsPastMain, underTodaysIds } from './module-graph.js'
import { MAP, moduleMap } from './modules.js'
import { SLOW } from './test-timing.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

describe('docs/generated/module-graph.md', () => {
  const committed = readFileSync(`${ROOT}${DOC}`, 'utf8')

  it('is what the code imports (run `pnpm docs:modules` after a change)', async () => {
    expect(committed).toBe(renderModuleGraph(MAP, await cruiseHost()))
  }, 60_000 * SLOW)

  it("has no row past main's", () => {
    expect(rowsPastMain(mainDoc() ?? committed, committed)).toEqual([])
  })
})

describe('rowsPastMain', () => {
  const doc = (imports: string, findings: string, cycles: string) =>
    `# t\n\n## Imports\n\n| From | To | Imports |\n|---|---|---|\n${imports}\n\n## Findings\n\n${findings}\n\n## Cycles\n\n${cycles}\n`
  const main = doc('| a | b | 3 |\n| b | c | 1 |', '| rule | a | b | 2 |', '| a | b | 3 |\n| b | a | 1 |')

  it('names an import or cycle pair main has none of, and a finding that is new or grew, by section', () => {
    const now = doc('| a | b | 3 |\n| b | c | 1 |\n| c | a | 1 |', '| rule | a | b | 3 |\n| rule | c | a | 1 |', '| a | b | 3 |\n| b | a | 1 |\n| c | a | 1 |')
    expect(rowsPastMain(main, now)).toEqual([
      'Imports: c | a: 1 (main: 0)',
      'Findings: rule | a | b: 3 (main: 2)',
      'Findings: rule | c | a: 1 (main: 0)',
      'Cycles: c | a: 1 (main: 0)',
    ])
  })

  it('lets more imports along an import or cycle pair main has pass, and a row shrink or go', () => {
    expect(rowsPastMain(main, doc('| a | b | 9 |\n| b | c | 1 |', '| rule | a | b | 2 |', '| a | b | 9 |\n| b | a | 1 |'))).toEqual([])
    expect(rowsPastMain(main, doc('| a | b | 2 |', 'None.', 'None.'))).toEqual([])
  })

  it("lets an import of a module main's document has no row for pass, and names that module's findings and cycles", () => {
    const now = doc('| a | b | 3 |\n| a | new/part port | 1 |\n| new/part | b | 2 |\n| a | c/part | 1 |', '| rule | new/part | a | 1 |', '| a | new/part | 1 |\n| new/part | a | 1 |')
    expect(rowsPastMain(main, now)).toEqual([
      'Imports: a | c/part: 1 (main: 0)',
      'Findings: rule | new/part | a: 1 (main: 0)',
      'Cycles: a | new/part: 1 (main: 0)',
      'Cycles: new/part | a: 1 (main: 0)',
    ])
  })

  it("lets a cycle between a module and its own port pass, both ways, and names one with a sub-module's or another module's port", () => {
    const cycles = '| a | a port | 1 |\n| a port | a | 1 |\n| a | a/part port | 1 |\n| a | c port | 1 |'
    expect(rowsPastMain(main, doc('| a | b | 3 |', 'None.', cycles))).toEqual(['Cycles: a | a/part port: 1 (main: 0)', 'Cycles: a | c port: 1 (main: 0)'])
    expect(rowsPastMain(main, doc('| a | a port | 1 |', '| a | a port | 1 |', 'None.'))).toEqual(['Imports: a | a port: 1 (main: 0)', 'Findings: a | a port: 1 (main: 0)'])
  })
})

describe('underTodaysIds', () => {
  it('shows a module renamed since under the id its folder has now, its port too, and no other word', () => {
    const map = moduleMap({ modules: [{ id: 'new/main', home: 'src/a/' }, { id: 'b', home: 'src/b/' }] })
    const then = "  { id: 'a', home: 'src/a/' },\n  { id: 'b', home: 'src/b/' },\n  { id: 'gone', home: 'src/gone/' },\n  { id: 'loose', files: ['src/x.ts'] },\n"
    expect(underTodaysIds('# a\n| a | b port | 3 |\n| rule-a | gone | a | 1 |\n| a port | loose | 2 |\n', then, map)).toBe('# a\n| new/main | b port | 3 |\n| rule-a | gone | new/main | 1 |\n| new/main port | loose | 2 |\n')
  })

  it('leaves a module that still exists under its own id when another has its old folder', () => {
    const map = moduleMap({ modules: [{ id: 'a', home: 'src/a/in/' }, { id: 'b', home: 'src/a/' }] })
    expect(underTodaysIds('| a | c | 1 |\n', "  { id: 'a', home: 'src/a/' },\n", map)).toBe('| a | c | 1 |\n')
  })
})
