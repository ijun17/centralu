import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { Seat } from '../apps/contract.js'
import { AGENT_TOOLS, APP_ACCESS_TOOLS, COMPACT_TOOLS, DELEGATE_TOOLS, MAIL_TOOLS, CENTRALU_TOOLS, READER_TOOLS } from './tool-definitions.js'
import { SEATS } from './tool-profiles.js'
import { seatAllows, toolDefsFor } from './tool-seats.js'

/**
 * The seat × tool matrix in docs/security-boundaries/tool-matrix.md (#382) is the code's, not a copy that drifts: every
 * tool Centralu serves has a row, every seat a column, and each cell says what `seatAllows` (execution)
 * and `toolDefsFor` (what the session sees) decide. The "none" column is the sessions that get no server.
 * The table is drawn for the `resident` tier, where every command is a tool; the default tier (#512) reaches the
 * Assistant's rare ones through centralu_run, and command-tier.test.ts checks that it reaches exactly these.
 */
const doc = readFileSync(fileURLToPath(new URL('../../../../docs/security-boundaries/tool-matrix.md', import.meta.url)), 'utf8')

function matrix(): { seats: string[]; rows: Map<string, string[]> } {
  const block = /<!-- tool-matrix:start -->\n([\s\S]*?)\n<!-- tool-matrix:end -->/.exec(doc)?.[1]
  if (!block) throw new Error('docs/security-boundaries/tool-matrix.md has no tool-matrix block')
  const lines = block.split('\n').map((l) => l.split('|').slice(1, -1).map((c) => c.trim()))
  const [header, , ...body] = lines
  const rows = new Map<string, string[]>()
  for (const cells of body) rows.set(cells[0]!.replace(/`/g, ''), cells.slice(1))
  return { seats: header!.slice(1), rows }
}

/** Each column's seat, by the heading the table gives it */
const COLUMNS: readonly (readonly [heading: string, seat: Seat])[] = [
  ['assistant', SEATS.assistant],
  ['coordinator', SEATS.coordinator],
  ['builder', SEATS.builder],
  ['worker', SEATS.worker],
  ["worker, Assistant's child", SEATS.assistantChild],
]
const ALL_TOOLS = [...new Set([...CENTRALU_TOOLS, ...READER_TOOLS, ...DELEGATE_TOOLS, ...AGENT_TOOLS, ...APP_ACCESS_TOOLS, ...MAIL_TOOLS, ...COMPACT_TOOLS].map((t) => t.name))]

describe('the tool matrix in docs/security-boundaries/tool-matrix.md (#382)', () => {
  const { seats, rows } = matrix()

  it('has a column for every seat, and one for sessions with none', () => {
    expect(seats).toEqual([...COLUMNS.map(([h]) => h), 'none'])
    expect(COLUMNS.map(([, s]) => s)).toEqual(expect.arrayContaining(Object.values(SEATS)))
  })

  it('has a row for every tool Centralu serves, and no other', () => {
    expect([...rows.keys()].sort()).toEqual([...ALL_TOOLS].sort())
  })

  it('says what seatAllows and toolDefsFor decide, cell by cell', () => {
    const wrong: string[] = []
    for (const [name, cells] of rows) {
      COLUMNS.forEach(([heading, seat], i) => {
        const said = cells[i] === 'yes'
        if (cells[i] !== 'yes' && cells[i] !== '—') wrong.push(`${name} × ${heading}: "${cells[i]}" is neither yes nor —`)
        if (seatAllows(seat, name, 'resident') !== said) wrong.push(`${name} × ${heading}: the table says ${said ? 'yes' : '—'}, seatAllows says ${!said ? 'yes' : '—'}`)
        if (toolDefsFor(seat, 'resident').some((t) => t.name === name) !== said) wrong.push(`${name} × ${heading}: the table and what the session is shown (toolDefsFor) differ`)
      })
      if (cells[COLUMNS.length] !== '—') wrong.push(`${name} × none: a session with no seat gets no Centralu server`)
    }
    expect(wrong).toEqual([])
  })
})
