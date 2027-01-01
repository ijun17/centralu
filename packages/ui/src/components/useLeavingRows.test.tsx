import { useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { useLeavingRows } from './useLeavingRows.js'

const rows = (...ids: string[]) => ids.map((id) => ({ id }))

describe('the rows on their way out (#2229)', () => {
  it('a list rebuilt on every pass with the same rows settles: a pass for the change that forced it and none of its own', () => {
    let passes = 0
    let seen: ReturnType<typeof useLeavingRows<{ id: string }>> = []
    function Probe() {
      passes += 1
      const [again, setAgain] = useState(false)
      if (!again) setAgain(true)
      seen = useLeavingRows(rows('a', 'b'), (row) => row.id)
      return null
    }
    renderToStaticMarkup(<Probe />)
    expect(passes).toBe(2)
    expect(seen.map((s) => [s.row.id, s.place])).toEqual([['a', 0], ['b', 1]])
  })
})
