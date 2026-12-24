import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

const GAP = 4
export const EDGE = 8

export type Placement = { top: number; left: number; maxHeight: number; above: boolean }

type Box = { top: number; bottom: number; left: number; right?: number }
type Options = {
  align?: 'left' | 'right'
  side?: 'below' | 'above'
  gap?: number
}

export function placeUnder(
  anchor: Box,
  size: { width: number; height: number },
  win: { width: number; height: number },
  { align = 'left', side = 'below', gap = GAP }: Options = {},
): Placement {
  const roomBelow = Math.max(0, win.height - EDGE - (anchor.bottom + gap))
  const roomAbove = Math.max(0, anchor.top - gap - EDGE)
  const [roomHere, roomThere] = side === 'below' ? [roomBelow, roomAbove] : [roomAbove, roomBelow]
  const flip = size.height > roomHere && roomThere > roomHere
  const above = (side === 'above') !== flip
  const maxHeight = above ? roomAbove : roomBelow
  const top = above ? anchor.top - gap - Math.min(size.height, roomAbove) : anchor.bottom + gap
  const from = align === 'right' ? (anchor.right ?? anchor.left) - size.width : anchor.left
  const left = Math.max(EDGE, Math.min(from, win.width - EDGE - size.width))
  return { top, left, maxHeight, above }
}

export function placeAt(
  point: { x: number; y: number },
  size: { width: number; height: number },
  win: { width: number; height: number },
): Placement {
  return placeUnder({ top: point.y, bottom: point.y, left: point.x }, size, win, { gap: 0 })
}

export type Anchor = RefObject<HTMLElement | null> | HTMLElement | null | { x: number; y: number }

const isPoint = (a: Anchor): a is { x: number; y: number } => a !== null && 'x' in a && 'y' in a
export const elementOf = (a: Anchor): HTMLElement | null => (a === null || isPoint(a) ? null : 'current' in a ? a.current : a)

export function useAnchoredPlacement(
  anchor: Anchor,
  popoverRef: RefObject<HTMLElement | null>,
  open: boolean,
  { align = 'left', side = 'below' }: Pick<Options, 'align' | 'side'> = {},
): Placement | null {
  const [placement, setPlacement] = useState<Placement | null>(null)
  const pointX = isPoint(anchor) ? anchor.x : null
  const pointY = isPoint(anchor) ? anchor.y : null
  const anchorRef = useRef(anchor)
  anchorRef.current = anchor
  const anchorKey = isPoint(anchor) ? null : anchor
  useLayoutEffect(() => {
    if (!open) {
      setPlacement(null)
      return
    }
    const place = () => {
      const a = anchorRef.current
      const el = popoverRef.current
      if (!el || a === null) return
      const zoom = Number(getComputedStyle(document.documentElement).getPropertyValue('--text-zoom')) || 1
      const borders = el.offsetHeight - el.clientHeight
      const size = { width: el.offsetWidth, height: el.scrollHeight + borders }
      const win = { width: window.innerWidth / zoom, height: window.innerHeight / zoom }
      let next: Placement
      if (isPoint(a)) {
        next = placeAt({ x: a.x / zoom, y: a.y / zoom }, size, win)
      } else {
        const target = elementOf(a)
        if (!target) return
        const r = target.getBoundingClientRect()
        const box = { top: r.top / zoom, bottom: r.bottom / zoom, left: r.left / zoom, right: r.right / zoom }
        next = placeUnder(box, size, win, { align, side })
      }
      setPlacement((p) => (p && p.top === next.top && p.left === next.left && p.maxHeight === next.maxHeight && p.above === next.above ? p : next))
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    window.addEventListener('transitionend', place)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    const el = popoverRef.current
    if (el && observer) for (const node of [el, ...Array.from(el.children)]) observer.observe(node)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      window.removeEventListener('transitionend', place)
      observer?.disconnect()
    }
  }, [open, anchorKey, pointX, pointY, popoverRef, align, side])
  return placement
}
