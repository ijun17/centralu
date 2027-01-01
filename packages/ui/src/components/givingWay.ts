import { useState } from 'react'

const SHRUNK_BY_ROUNDING = 1

export function howManyAway(room: number, needs: number, widths: number[], away: number): number {
  let full = widths.slice(0, away).reduce((sum, width) => sum + width, needs)
  let next = 0
  for (const width of widths) {
    if (full - room <= (next < away ? 0 : SHRUNK_BY_ROUNDING)) break
    full -= width
    next++
  }
  return next
}

type Place = 'row' | 'content' | 'first' | 'second' | 'last'

function watchRow(tighter: number, setAway: (away: number) => void) {
  const at = new Map<Place, HTMLElement>()
  const widthOf = (part: Place) => {
    const el = at.get(part)
    return el?.parentElement ? el.offsetWidth + (parseFloat(getComputedStyle(el.parentElement).columnGap) || 0) : 0
  }
  const measure = () => {
    const row = at.get('row')
    const content = at.get('content')
    if (row && content)
      setAway(howManyAway(row.offsetWidth, content.offsetWidth, [widthOf('first'), widthOf('second'), tighter, widthOf('last')], Number(content.dataset.away)))
  }
  let sizes: ResizeObserver | undefined
  const watch = (place: Place) => (el: HTMLElement) => {
    at.set(place, el)
    sizes ??= new ResizeObserver(measure)
    sizes.observe(el)
    return () => {
      at.delete(place)
      sizes?.unobserve(el)
    }
  }
  return { row: watch('row'), content: watch('content'), first: watch('first'), second: watch('second'), last: watch('last') }
}

export function useGivingWay(tighter: number) {
  const [away, setAway] = useState(0)
  const [refs] = useState(() => watchRow(tighter, setAway))
  return { away, refs }
}

export type GivingWay = ReturnType<typeof useGivingWay>
