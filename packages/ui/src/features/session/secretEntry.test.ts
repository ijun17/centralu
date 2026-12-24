import { describe, expect, it } from 'vitest'
import { MAIL_SECRET_MAX_CHARS } from '@cc/protocol/client'
import { holdsLines, linesHeld, pastedInto, secretReady, secretRefusal, shownName } from './secretEntry.js'

describe('what is pasted into the value of a secret (#3014)', () => {
  it('is held as it came when it has a line break of any kind, and is left to the field when it has none', () => {
    for (const pasted of ['a\r\nb\r\n', '\n', '  a\n', 'a\rb']) expect(pastedInto('', { start: 0, end: 0 }, pasted)).toBe(pasted)
    for (const pasted of ['abc', '  abc  ', '\tabc']) expect(pastedInto('', { start: 0, end: 0 }, pasted)).toBeNull()
  })

  it('goes where the caret or the selection is, and takes the place of lines held before', () => {
    expect(pastedInto('abcd', { start: 1, end: 3 }, 'X\n')).toBe('aX\nd')
    expect(pastedInto('old\nkey', { start: 0, end: 7 }, 'new\nkey')).toBe('new\nkey')
    expect(pastedInto('old\nkey', { start: 0, end: 7 }, 'short')).toBe('short')
  })

  it('is told by its count of lines, with a last line break ending the last line', () => {
    expect(['a\nb', 'a\nb\n', 'a\r\nb\r\n', 'a\rb', 'a\n\nb', 'a\n', '\n'].map(linesHeld)).toEqual(['2 lines', '2 lines', '2 lines', '2 lines', '3 lines', '1 line and a line break', '1 line and a line break'])
    expect(['abc', 'a\nb'].map(holdsLines)).toEqual([false, true])
  })
})

describe('a secret that can be added (#3014)', () => {
  it('has a name and a value, up to the limit; one over it says the limit and nothing of the value', () => {
    expect(secretReady({ name: 'KEY', value: 'x'.repeat(MAIL_SECRET_MAX_CHARS) })).toBe(true)
    for (const name of [' ', '\u200b\u200d', '\u202e']) expect(secretReady({ name, value: 'x' })).toBe(false)
    expect(shownName({ name: ' NPM\u202eTOKEN ', value: 'x' })).toBe('NPM TOKEN')
    expect(secretReady({ name: 'KEY', value: '' })).toBe(false)
    expect(secretReady({ name: 'KEY', value: ' ' })).toBe(true)
    const over = { name: 'KEY', value: 'x'.repeat(MAIL_SECRET_MAX_CHARS + 1) }
    expect(secretReady(over)).toBe(false)
    expect(secretRefusal(over)).toBe('A secret can hold at most 65,536 characters.')
  })
})
