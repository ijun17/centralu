import { describe, expect, it } from 'vitest'
import { quoted } from './quoting.js'

describe('quoting another party’s words', () => {
  it('a line break of any kind cannot leave a line unquoted', () => {
    const lineBreaks = ['\r\n', '\n', '\r', String.fromCharCode(0x85), String.fromCharCode(0x2028), String.fromCharCode(0x2029)]
    const text = quoted(lineBreaks.map((b, i) => `a${i}${b}`).join('') + 'end')
    const lines = text.split('\n')
    expect(lines.every((l) => l.startsWith('> '))).toBe(true)
    expect(lines).toHaveLength(lineBreaks.length + 1)
  })
})
