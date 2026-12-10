import { describe, expect, it } from 'vitest'
import { HIDDEN_CHARS, displayName, oneLinePath, oneLineText, plainLine, plainLines } from './plain-line.js'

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

describe('displayName and oneLineText: a name and free text on one line (#120, #2755)', () => {
  it('collapses control and format characters to a single space, and truncates at 120 characters', () => {
    expect(displayName(' a\nb\r\n\tc\u200bd ', 120)).toBe('a b c d')
    expect(displayName('x'.repeat(121), 120)).toBe(`${'x'.repeat(120)}…`)
    expect(displayName('x'.repeat(120), 120)).toBe('x'.repeat(120))
  })

  it('takes the line and paragraph separators, NEL and bidi controls too, as oneLineText does (#428)', () => {
    expect(displayName('a\u2028b\u2029c\u0085d\u202Ee\u2066f', 120)).toBe('a b c d e f')
    expect(oneLineText(' a \t\u00a0 b ')).toBe('a b')
    expect(oneLineText('abcdef', 3)).toBe('abc…')
    expect(oneLineText(undefined)).toBe('')
    // A value that is not text: a number is written out, an object is no text (not '[object Object]')
    expect(oneLineText(42)).toBe('42')
    expect(oneLineText({ name: 'x' })).toBe('')
    expect(oneLineText(['a', 'b'])).toBe('')
    // Hidden text in tag characters goes; the joiners a name is written with stay
    expect(oneLineText('ok\u{e0049}\u{e0067}x')).toBe('ok x')
    expect(oneLineText('👩\u200d💻 \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 co\u00adop')).toBe(
      '👩\u200d💻 \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 co\u00adop',
    )
  })

  it('displayName leaves no hidden character in a name, the joiners included: no name passes for another (#2755)', () => {
    expect(displayName('ad\u00admin')).toBe('ad min')
    expect(displayName('[\u200dCentralu]')).toBe('[ Centralu]')
    expect(displayName('a\u200cb')).toBe('a b')
    // The free-text rule keeps them
    expect(oneLineText('ad\u00admin')).toBe('ad\u00admin')
  })
})
