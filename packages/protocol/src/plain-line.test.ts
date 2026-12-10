import { describe, expect, it } from 'vitest'
import { HIDDEN_CHARS, oneLinePath, oneLineText, plainLine, plainLines } from './plain-line.js'

describe('a message body as one plain line (#2228)', () => {
  it('drops emphasis, code, link and image marks and keeps their words', () => {
    expect(plainLine('**배경** and *this* and __that__ and ~~gone~~ and `code` and [a link](https://x.test/y) and ![shot](a.png)', 200)).toBe('배경 and this and that and gone and code and a link and shot')
  })

  it('drops a line’s own marks: heading, quote, bullet, number, task box and fence', () => {
    expect(plainLine('# Title\n> quoted\n- one\n1. two\n- [x] three\n```ts\nlet a = 1', 200)).toBe('Title quoted one two three ts let a = 1')
  })

  it('keeps what only looks like a mark: snake_case, 2 * 3 and a lone star', () => {
    expect(plainLine('set max_retry_count to 2 * 3 * 4 and rate*', 200)).toBe('set max_retry_count to 2 * 3 * 4 and rate*')
  })

  it('cuts after the marks are gone, on one line', () => {
    expect(plainLine('**abcdefghij**\nklm', 5)).toBe('abcde…')
  })
})

describe('the first lines of a body for a card (#2229)', () => {
  it('keeps the lines as plain words, drops empty ones and cuts to the lines and characters given', () => {
    expect(plainLines('**Which** branch?\n\n- main\n- release\nand more', 3, 100)).toBe('Which branch?\nmain\nrelease')
    expect(plainLines('abcdefghij', 3, 5)).toBe('abcde…')
  })
})

// #2734: one set for every one-line rule; each character on its side of it
describe('the one set of what a line does not show', () => {
  const hidden = ['\u0000', '\n', '\u0085', '\u2028', '\u2029', '\u202e', '\u2066', '\u061c', '\u200b', '\u2060', '\ufeff', '\u2061', '\u{e0041}']
  // A name is written with them; between two letters they make a lookalike of another name
  const joiners = ['\u200d', '\u200c', '\u00ad']
  const shown = ['a', ' ', '\u00a0', '\u0645', '👩']

  it('HIDDEN_CHARS refuses in a typed name what hides, and the joiners too', () => {
    for (const c of [...hidden, ...joiners]) expect(HIDDEN_CHARS.test(`a${c}b`), JSON.stringify(c)).toBe(true)
    for (const c of shown) expect(HIDDEN_CHARS.test(`a${c}b`), JSON.stringify(c)).toBe(false)
  })

  it('oneLineText takes out what hides and white space, and keeps the joiners a name is written with', () => {
    for (const c of hidden) expect(oneLineText(`a${c}b`), JSON.stringify(c)).toBe('a b')
    for (const c of [...joiners, ...shown].filter((c) => !/\s/.test(c))) expect(oneLineText(`a${c}b`), JSON.stringify(c)).toBe(`a${c}b`)
  })

  it('oneLinePath takes out only what breaks a line: a path keeps its spaces, joiners and format characters', () => {
    expect(oneLinePath('/a  b/👩\u200d💻\u202e/c\nd\u2028e\u0085f')).toBe('/a  b/👩\u200d💻\u202e/c d e f')
  })
})
