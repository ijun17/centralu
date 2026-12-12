import { describe, expect, it } from 'vitest'
import { ROW_MENU_PAD, rowButton } from './layout.js'

describe('rowButton', () => {
  it('marks an open row by its fill alone, its text where an idle row has it (owner, 2026-12-13, #2838)', () => {
    const open = rowButton(true, ROW_MENU_PAD).split(' ')
    const idle = rowButton(false, ROW_MENU_PAD).split(' ')
    expect(open.filter((c) => c.startsWith('border'))).toEqual([])
    expect(open.find((c) => c.startsWith('pl-'))).toBe(idle.find((c) => c.startsWith('pl-')))
  })
})
