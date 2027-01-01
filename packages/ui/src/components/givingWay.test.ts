import { describe, expect, it } from 'vitest'
import { howManyAway } from './givingWay.js'

const FIXED = 100
const WIDTHS = [60, 40, 24, 50]

function settle(room: number, from: number): number[] {
  const seen = [from]
  for (let i = 0; i < 5; i++) {
    const away = seen.at(-1)!
    const shown = WIDTHS.slice(away).reduce((sum, w) => sum + w, 0)
    seen.push(howManyAway(room, FIXED + shown, WIDTHS, away))
  }
  return seen
}

describe('howManyAway', () => {
  it('takes the parts away in order, and only as many as the row lacks room for', () => {
    expect([274, 250, 214, 200, 174, 150, 149, 100].map((room) => settle(room, 0).at(-1))).toEqual([0, 1, 1, 2, 2, 3, 3, 4])
  })

  it('settles at every width in one step, whatever was away before', () => {
    for (let room = 90; room <= 280; room += 0.5)
      for (const from of [0, 1, 2, 3, 4]) {
        const [, first, ...rest] = settle(room, from)
        expect(new Set(rest), `room ${room} from ${from}`).toEqual(new Set([first]))
      }
  })

  it('brings a part back only once it fits whole', () => {
    expect(settle(273, 0).at(-1)).toBe(0)
    expect(settle(273, 1).at(-1)).toBe(1)
    expect(settle(274, 1).at(-1)).toBe(0)
  })
})
