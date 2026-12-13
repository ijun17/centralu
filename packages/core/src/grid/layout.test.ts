import { describe, expect, it } from 'vitest'
import { MAX_PANEL_H, MIN_PANEL_W, addPanel, columnsFor, removePanel, rowsFor, visiblePanels } from './layout.js'

const H = 900

describe('rowsFor', () => {
  it('makes as many rows as the count divided by the columns', () => {
    expect(rowsFor(6, 3)).toBe(2)
    expect(rowsFor(4, 3)).toBe(2)
    expect(rowsFor(3, 3)).toBe(1)
  })

  it('an empty arrangement has no rows', () => {
    expect(rowsFor(0, 3)).toBe(0)
  })

  it('the division does not break when the columns come in as 0', () => {
    expect(rowsFor(3, 0)).toBe(3)
  })
})

describe('columnsFor', () => {
  it('several columns when wide, one when narrow', () => {
    expect(columnsFor(1600, H, 6)).toBe(3)
    expect(columnsFor(800, H, 6)).toBe(2)
    expect(columnsFor(400, H, 6)).toBe(1)
  })

  it('a panel never goes below the minimum width — that is why the grid was held back', () => {
    for (const w of [500, 900, 1400, 2200, 2560, 4000]) {
      for (let n = 2; n <= 12; n++) {
        const cols = columnsFor(w, H, n)
        if (cols > 1) expect(w / cols).toBeGreaterThanOrEqual(MIN_PANEL_W)
      }
    }
  })

  it('makes no more columns than items — the extra ones would only be empty cells', () => {
    expect(columnsFor(2000, H, 2)).toBe(2)
    expect(columnsFor(2000, H, 1)).toBe(1)
  })

  it('four panels go 2×2 — three across leaves two cells empty and every panel narrower', () => {
    for (const w of [1280, 1440, 1600, 1800, 2560]) expect(columnsFor(w, H, 4)).toBe(2)
  })

  it('the same rule for every count, not a special case for four', () => {
    expect([2, 3, 4, 5, 6, 7, 8, 9].map((n) => columnsFor(1600, H, n))).toEqual([2, 3, 2, 3, 3, 4, 4, 3])
    expect([2, 3, 4, 5, 6, 7, 8, 9].map((n) => columnsFor(1280, H, n))).toEqual([2, 3, 2, 3, 3, 3, 3, 3])
  })

  it('a wide screen may hold more than three columns — the limit is the panel width, not a count', () => {
    expect(columnsFor(4000, H, 12)).toBe(4)
    expect(columnsFor(2560, H, 7)).toBe(4)
    expect(columnsFor(2560, H, 8)).toBe(4)
    expect(columnsFor(2560, H, 5)).toBe(5)
  })

  it('where two counts leave the same cells empty, the wider panels win', () => {
    expect(columnsFor(2560, H, 6)).toBe(3)
    expect(columnsFor(2560, H, 4)).toBe(2)
  })

  it('no column count that fits leaves fewer cells empty', () => {
    for (const w of [1280, 1440, 1600, 1800, 2560]) {
      const fits = Math.max(1, Math.floor(w / MIN_PANEL_W))
      for (let n = 2; n <= 9; n++) {
        const cols = columnsFor(w, H, n)
        const empty = cols * rowsFor(n, cols) - n
        for (let c = 1; c <= Math.min(n, fits); c++) {
          const rows = rowsFor(n, c)
          if (rows > c) continue
          expect(c * rows - n).toBeGreaterThanOrEqual(empty)
        }
      }
    }
  })

  it('never comes out taller than it is wide while the width allows otherwise', () => {
    for (const w of [1280, 1440, 1600, 1800, 2560, 4000]) {
      const fits = Math.max(1, Math.floor(w / MIN_PANEL_W))
      for (let n = 2; n <= 12; n++) {
        if (fits * fits < n) continue
        expect(rowsFor(n, columnsFor(w, H, n))).toBeLessThanOrEqual(columnsFor(w, H, n))
      }
    }
  })

  it('a screen tall enough to make a panel absurd gets another row — and only then', () => {
    expect(columnsFor(2260, 1388, 3)).toBe(3)
    expect(columnsFor(4820, 2828, 3)).toBe(2)
    expect(columnsFor(1140, 2508, 3)).toBe(2)
    expect(columnsFor(1140, MAX_PANEL_H, 2)).toBe(1)
    expect(columnsFor(1140, MAX_PANEL_H - 1, 2)).toBe(2)
  })

  it('two panels on a 5K screen give the shape up rather than the height limit', () => {
    expect(columnsFor(4820, 2828, 2)).toBe(1)
  })

  it('the height decides nothing at all on any screen under the limit', () => {
    for (const h of [848, 1028, 1065, 1388]) {
      for (const w of [1140, 1428, 1620, 2260]) {
        for (let n = 2; n <= 12; n++) expect(columnsFor(w, h, n)).toBe(columnsFor(w, 0, n))
      }
    }
  })
})

describe('addPanel / removePanel', () => {
  it('appends at the end', () => {
    expect(addPanel(['a'], 'b')).toEqual(['a', 'b'])
  })

  it('placing it twice does not make two', () => {
    expect(addPanel(['a', 'b'], 'a')).toEqual(['a', 'b'])
  })

  it('removing one leaves the order of the rest as it was', () => {
    expect(removePanel(['a', 'b', 'c'], 'b')).toEqual(['a', 'c'])
  })

  it('does not touch the original', () => {
    const ids = ['a', 'b']
    addPanel(ids, 'c')
    removePanel(ids, 'a')
    expect(ids).toEqual(['a', 'b'])
  })
})

describe('visiblePanels', () => {
  it('does not draw sessions that are gone', () => {
    expect(visiblePanels(['a', 'gone', 'b'], new Set(['a', 'b']))).toEqual(['a', 'b'])
  })

  it('keeps the order as it was', () => {
    expect(visiblePanels(['b', 'a'], new Set(['a', 'b']))).toEqual(['b', 'a'])
  })
})
