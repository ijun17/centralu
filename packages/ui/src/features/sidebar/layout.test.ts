import { describe, expect, it } from 'vitest'
import { groupRow } from './layout.js'

describe('groupRow', () => {
  it('marks an open row by its fill alone, its text where an idle row has it (owner, 2026-12-13, #2838)', () => {
    const open = groupRow(1, true).split(' ')
    const idle = groupRow(1, false).split(' ')
    expect(open.filter((c) => c.startsWith('border'))).toEqual([])
    expect(open.filter((c) => /^(ml|pl)-/.test(c))).toEqual(idle.filter((c) => /^(ml|pl)-/.test(c)))
  })
})
