import { describe, expect, it } from 'vitest'
import { withPiece, withStored } from './streamedText.js'

const REPLY = 'abab  abababab ab'
type Held = Parameters<typeof withPiece>[0]
const heard = (from: number, to: number, held: Held = { text: '' }, size = 2) => {
  let row = held
  for (let at = from; at < to; at += size) row = withPiece(row, { text: REPLY.slice(at, Math.min(to, at + size)), storedTextLength: Math.min(to, at + size) })
  return row
}

describe('a stored text and the pieces heard since', () => {
  it('join without a hole or a double wherever the window came in and the page was read', () => {
    for (let from = 0; from <= REPLY.length; from++)
      for (let to = from + 1; to <= REPLY.length; to++)
        for (let read = from; read <= REPLY.length; read++)
          expect(withStored(heard(from, to), REPLY.slice(0, read)).text).toBe(REPLY.slice(0, Math.max(read, to)))
  })

  it('stay the stored text alone when a stretch between them was not heard', () => {
    expect(withStored(heard(8, 12), REPLY.slice(0, 6)).text).toBe(REPLY.slice(0, 6))
    expect(withStored(heard(8, 12, heard(0, 4)), REPLY.slice(0, 6)).text).toBe(REPLY.slice(0, 6))
  })

  it('stay whole when an older page is drawn after the newest', () => {
    const drawn = heard(10, 12, { text: REPLY.slice(0, 10) })
    expect(withStored(drawn, REPLY.slice(0, 3)).text).toBe(REPLY.slice(0, 12))
  })

  it('are whole after a join, also when an older page is drawn next', () => {
    const joined = withStored(heard(8, 10), REPLY.slice(0, 8))
    expect(withStored(joined, REPLY.slice(0, 6)).text).toBe(REPLY.slice(0, 10))
  })

  it('claim no end the text no longer has once the stored text stands alone', () => {
    const alone = withStored(heard(8, 12), REPLY.slice(0, 6))
    expect(withStored(alone, REPLY.slice(0, 4)).text).toBe(REPLY.slice(0, 6))
  })

  it('count from the end when the host left out the white space before the first piece', () => {
    const live = withPiece(withPiece({ text: '' }, { text: '\n\nabc', storedTextLength: 3 }), { text: 'de', storedTextLength: 5 })
    expect(withStored(live, 'ab').text).toBe('abcde')
  })

  it('go by the text itself when the host sends no length, also after one that did', () => {
    const live = withPiece(heard(0, 4), { text: 'xy' })
    expect(withStored(live, 'abab').text).toBe('ababxy')
    expect(withStored(live, 'abab__').text).toBe('abab__')
  })
})
