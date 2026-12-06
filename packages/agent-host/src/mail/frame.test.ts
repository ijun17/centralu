import { describe, expect, it } from 'vitest'
import { deliveryLine, quoted } from './frame.js'

describe('quoting another party’s words', () => {
  it('a line break of any kind cannot leave a line unquoted', () => {
    const lineBreaks = ['\r\n', '\n', '\r', String.fromCharCode(0x85), String.fromCharCode(0x2028), String.fromCharCode(0x2029)]
    const text = quoted(lineBreaks.map((b, i) => `a${i}${b}`).join('') + 'end')
    const lines = text.split('\n')
    expect(lines.every((l) => l.startsWith('> '))).toBe(true)
    expect(lines).toHaveLength(lineBreaks.length + 1)
  })
})

describe('the line a delivery leaves in the conversation (#2332)', () => {
  it('says how many and from whom, with "and" before the last party and no glyph', () => {
    expect(deliveryLine(1, new Set(['Centralu']))).toBe('1 message from Centralu')
    expect(deliveryLine(2, new Set(['your child session', 'Centralu']))).toBe('2 messages from your child session and Centralu')
    expect(deliveryLine(4, new Set(['your child session', 'a session of your project', 'Centralu']))).toBe(
      '4 messages from your child session, a session of your project and Centralu',
    )
  })
})
