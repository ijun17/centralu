import { Virtualizer } from '@tanstack/react-virtual'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  forgetUnlistedSizes,
  distanceFromBottom,
  rowKeys,
  trackEnd,
  isAtBottom,
  INPUT_GRACE_MS,
  isScrollUpKey,
  laidOutAsMeasured,
  writeScroll,
} from './scroll.js'

describe('is it at the bottom', () => {
  it('exactly at the bottom', () => {
    expect(isAtBottom({ scrollTop: 900, scrollHeight: 1000, clientHeight: 100 })).toBe(true)
  })

  it('a little above still counts as the bottom — it will never line up exactly to the pixel', () => {
    expect(isAtBottom({ scrollTop: 850, scrollHeight: 1000, clientHeight: 100 })).toBe(true)
  })

  it('not the bottom once scrolled far up', () => {
    expect(isAtBottom({ scrollTop: 0, scrollHeight: 1000, clientHeight: 100 })).toBe(false)
  })

  it('the distance is 0 or less when the content is smaller than the viewport', () => {
    expect(distanceFromBottom({ scrollTop: 0, scrollHeight: 100, clientHeight: 100 })).toBe(0)
  })
})

describe('whether the person is moving the list', () => {
  it('only keys that scroll up count', () => {
    for (const key of ['PageUp', 'ArrowUp', 'Home']) expect(isScrollUpKey({ key, shiftKey: false })).toBe(true)
    expect(isScrollUpKey({ key: ' ', shiftKey: true })).toBe(true)
    for (const key of ['PageDown', 'ArrowDown', 'End', ' ', 'a'])
      expect(isScrollUpKey({ key, shiftKey: false })).toBe(false)
  })
})

describe('whether the person has left the end', () => {
  const pos = (scrollTop: number, scrollHeight = 1986) => ({ scrollTop, scrollHeight, clientHeight: 550 })
  const END = 1436
  const later = (ms: number) => vi.spyOn(performance, 'now').mockReturnValue(performance.now() + ms)
  const leaving = (from = pos(END)) => {
    const end = trackEnd()
    end.leave(from, from.scrollTop)
    return end
  }
  afterEach(() => vi.restoreAllMocks())

  it('not before an input or a movement, nor by content that landed before the event', () => {
    const end = trackEnd()
    expect(end.place()).toBe('end')
    end.scrolled(pos(END, 2900), END, false)
    expect(end.place()).toBe('end')
  })

  it('from the input on, before anything moved, and for good once the view moved up by a pixel', () => {
    const end = leaving()
    expect(end.place()).toBe('leaving')
    end.scrolled(pos(END - 1), END, false)
    later(60_000)
    expect(end.place()).toBe('away')
  })

  it('an input that moved nothing is over after its grace, and another one begins it anew', () => {
    const end = leaving()
    later(INPUT_GRACE_MS - 1)
    expect(end.place()).toBe('leaving')
    end.leave(pos(END), END)
    later(INPUT_GRACE_MS - 1)
    expect(end.place()).toBe('leaving')
    later(1)
    expect(end.place()).toBe('end')
  })

  it('a conversation with nothing above the view cannot be left', () => {
    expect(leaving(pos(0, 300)).place()).toBe('end')
  })

  it('a movement that was there before its input was heard counts', () => {
    const end = trackEnd()
    end.leave(pos(END - 240), END)
    end.scrolled(pos(END - 240), END, false)
    expect(end.place()).toBe('away')
  })

  it('a view moved up and away with no input heard has left — a script or a screen reader', () => {
    const end = trackEnd()
    end.scrolled(pos(0), END, false)
    expect(end.place()).toBe('away')
  })

  it('a slow scroll up, a pixel or two per event, still adds up to leaving', () => {
    const end = trackEnd()
    for (let top = END - 2; top >= END - 100; top -= 2) end.scrolled(pos(top), END, false)
    expect(end.place()).toBe('away')
  })

  it('a small drop nobody made, and a clamp after the content shrank, are layout', () => {
    const end = trackEnd()
    end.scrolled(pos(END - 54), END, false)
    end.scrolled(pos(END - 54, 1932), END, false)
    expect(end.place()).toBe('end')
  })

  it('is over once the view moved down, nearer to the end, and is near it', () => {
    const end = leaving()
    end.scrolled(pos(0), END, false)
    end.scrolled(pos(END - 81), 0, false)
    expect(end.place()).toBe('away')
    end.scrolled(pos(END - 79), END - 81, false)
    expect(end.place()).toBe('end')
  })

  it('rows that shrink below the view, or grow above it, do not bring it back', () => {
    const end = leaving()
    end.scrolled(pos(END - 60), END, false)
    end.scrolled(pos(END - 60, 1976), END - 60, false)
    end.scrolled(pos(END - 50, 1986), END - 60, false)
    expect(end.place()).toBe('away')
  })

  it('after a clamp too, so that rows above shifting the view down later are no movement up', () => {
    const end = leaving()
    end.scrolled(pos(END - 40, 1946), END, false)
    end.scrolled(pos(END - 30, 2056), END - 40, false)
    expect(end.place()).toBe('leaving')
  })

  it('a movement up is measured from where the browser shifted the view for a new row', () => {
    const end = leaving()
    end.scrolled(pos(END + 87, 2075), END, false)
    expect(end.place()).toBe('leaving')
    end.scrolled(pos(END + 83, 2075), END + 87, false)
    expect(end.place()).toBe('away')
  })

  it('the browser clamping the view to the end is no movement up, and brings back a view that had left', () => {
    const end = leaving()
    end.scrolled(pos(END - 40, 1946), END, false)
    expect(end.place()).toBe('leaving')
    end.leave(pos(END - 40, 1946), END)
    expect(end.place()).toBe('leaving')
    end.scrolled(pos(END - 70, 1946), END - 40, false)
    expect(end.place()).toBe('away')
    end.scrolled({ scrollTop: END - 100, scrollHeight: 1946, clientHeight: 610 }, END - 70, false)
    expect(end.place()).toBe('leaving')
    later(INPUT_GRACE_MS)
    expect(end.place()).toBe('end')
  })

  it('a clamp to an end that is a fraction of a pixel off, as browsers round heights, is no movement up either', () => {
    const end = leaving({ scrollTop: 1436.4, scrollHeight: 1986, clientHeight: 550 })
    end.scrolled({ scrollTop: 1396.1, scrollHeight: 1946, clientHeight: 550 }, 1436.4, false)
    expect(end.place()).toBe('leaving')
  })

  it('the end reached in one step brings it back also where the view was let go of at the end, but not the same place again', () => {
    const end = trackEnd()
    end.settle(pos(END), false)
    end.scrolled(pos(END), END, false)
    expect(end.place()).toBe('away')
    end.scrolled(pos(END + 50, 2036), END, false)
    expect(end.place()).toBe('end')
  })

  it('an input that moves nothing leaves a view that had left where it is', () => {
    const end = trackEnd()
    end.settle(pos(300), false)
    end.leave(pos(300), 300)
    later(INPUT_GRACE_MS)
    expect(end.place()).toBe('away')
  })

  it('a landing that passes the end does not bring it back', () => {
    const end = trackEnd()
    end.settle(pos(0), false)
    end.scrolled(pos(END), 0, true)
    expect(end.place()).toBe('away')
    end.scrolled(pos(END - 40, 1946), END, true)
    expect(end.place()).toBe('away')
  })
})

describe('the virtual scroller’s compensation write', () => {
  const writer = (scrollTop: number) => {
    const writes: number[] = []
    return { el: { scrollTop, scrollTo: (o: ScrollToOptions) => void writes.push(o.top!) }, writes }
  }

  it('shifts the view from where it is, not from the offset the scroller last saw', () => {
    const { el, writes } = writer(2350)
    writeScroll(el, 1436, { adjustments: 860 })
    expect(writes).toEqual([3210])
  })

  it('while the view sticks to the end, a compensation is not written: it would read as the person scrolling up (#424)', () => {
    const { el, writes } = writer(4596)
    writeScroll(el, 4596, { adjustments: -304 }, true)
    expect(writes).toEqual([])
    writeScroll(el, 400, {}, true)
    expect(writes).toEqual([400])
  })

  it('any other write is an absolute target and goes through as is', () => {
    const { el, writes } = writer(2350)
    writeScroll(el, 400, {})
    writeScroll(el, 500, { adjustments: undefined })
    expect(writes).toEqual([400, 500])
  })
})

describe('rowKeys (#64)', () => {
  it('keeps each row its own key when the keys are already unique', () => {
    expect(rowKeys([{ seq: 3 }, { seq: 1 }, { seq: 2 }])).toEqual([3, 1, 2])
  })

  it('gives a later row that shares a key one of its own, and leaves the first as it was', () => {
    const keys = rowKeys([{ seq: 1 }, { seq: 7 }, { seq: 2 }, { seq: 7 }, { seq: 7 }])
    expect(keys.slice(0, 3)).toEqual([1, 7, 2])
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('forgetUnlistedSizes (#392)', () => {
  const list = (keys: readonly (number | string)[]) =>
    new Virtualizer<HTMLDivElement, HTMLDivElement>({
      count: keys.length,
      getScrollElement: () => null,
      estimateSize: () => 64,
      getItemKey: (i) => keys[i]!,
      scrollToFn: () => {},
      observeElementRect: () => {},
      observeElementOffset: () => {},
    })

  it('the virtual list keeps the height of a row that left it until the list prunes it', () => {
    const first = Array.from({ length: 300 }, (_, i) => i + 1)
    const v = list(first)
    v.getTotalSize()
    for (let i = 0; i < first.length; i++) v.resizeItem(i, 100 + i)
    const next = [1000, 1001]
    v.setOptions({ ...v.options, count: next.length, getItemKey: (i) => next[i]! })
    v.getTotalSize()
    expect(v.itemSizeCache.size).toBe(300)
    forgetUnlistedSizes(v.itemSizeCache, next)
    expect(v.itemSizeCache.size).toBe(0)
  })

  it('never keeps more heights than the list has rows, nor one the list lacks, at every size around the cache', () => {
    for (let shown = 0; shown <= 120; shown++) {
      for (const next of new Set([0, 1, Math.max(shown - 1, 0), shown, shown + 1, 2 * shown])) {
        const sizes = new Map<number | string, number>(Array.from({ length: shown }, (_, i) => [i, 10 + i]))
        const keys = Array.from({ length: next }, (_, i) => (i < shown / 2 ? i : `new@${i}`))
        forgetUnlistedSizes(sizes, keys)
        expect(sizes.size).toBeLessThanOrEqual(next)
        if (shown > next) expect([...sizes.keys()].filter((k) => !keys.includes(k))).toEqual([])
      }
    }
  })

  it('keeps the height of every row still in the list', () => {
    const sizes = new Map<number | string, number>([
      [1, 40],
      [2, 50],
      [3, 60],
      ['3@4', 70],
    ])
    forgetUnlistedSizes(sizes, [2, '3@4'])
    expect([...sizes]).toEqual([
      [2, 50],
      ['3@4', 70],
    ])
  })
})

describe('laidOutAsMeasured (#61)', () => {
  const rows = [
    { index: 10, top: 1000, height: 100 },
    { index: 11, top: 1100, height: 100 },
    { index: 12, top: 1200, height: 100 },
    { index: 13, top: 1300, height: 100 },
  ]

  it('holds when the row aimed at is mounted where it is aimed and the rows above it meet end to end', () => {
    expect(laidOutAsMeasured(rows, 12, 1200)).toBe(true)
  })

  it('does not hold while a row above has grown and its new height has not reached the scroller', () => {
    const grown = rows.map((r) => (r.index === 11 ? { ...r, height: 172 } : r))
    expect(laidOutAsMeasured(grown, 12, 1200)).toBe(false)
  })

  it('ignores a row below the one aimed at, whose height does not move the aim', () => {
    const below = rows.map((r) => (r.index === 13 ? { ...r, height: 400 } : r))
    expect(laidOutAsMeasured(below, 12, 1200)).toBe(true)
  })

  it('does not hold while the row aimed at is not mounted, or not yet where it is aimed', () => {
    expect(laidOutAsMeasured(rows.filter((r) => r.index !== 12), 12, 1200)).toBe(false)
    expect(laidOutAsMeasured(rows, 12, 1272)).toBe(false)
  })

  it('skips a row held outside the range, which is not next to its neighbours', () => {
    const held = [{ index: 2, top: 200, height: 300 }, ...rows]
    expect(laidOutAsMeasured(held, 12, 1200)).toBe(true)
  })

  it('takes a pixel of rounding', () => {
    const rounded = rows.map((r) => (r.index === 11 ? { ...r, height: 100.6 } : r))
    expect(laidOutAsMeasured(rounded, 12, 1200.4)).toBe(true)
  })
})
