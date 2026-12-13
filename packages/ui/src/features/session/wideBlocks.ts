import { useLayoutEffect, useRef, type RefObject } from 'react'

/*
 * A message's code blocks and tables scroll sideways only under the pointer (styles/index.css, `.cc-md pre`). At rest
 * one that is wider than its box is clipped and has no bar; under the pointer its bar comes back. Where a bar takes room
 * (Windows, a Mac with a mouse) that would move everything below it, so a block that overflows is marked `data-wide`
 * and keeps the bar's room at rest: `--scrollbar-taken`, measured once, is 0 where bars are drawn over the content.
 * A clipped box is no scroller, which Chromium would have let the keyboard reach, so a wide one takes focus itself and
 * scrolls while focused (`:focus-within`).
 */

let shared: ResizeObserver | null = null
let measured = false

function markWide(el: Element): void {
  const wide = el.scrollWidth > el.clientWidth
  el.toggleAttribute('data-wide', wide)
  if (wide) el.setAttribute('tabindex', '0')
  else el.removeAttribute('tabindex')
}

/** How much height a horizontal bar takes in this engine, with this stylesheet's bars */
function measureScrollbar(): void {
  if (measured) return
  measured = true
  const probe = document.createElement('div')
  probe.style.cssText = 'position:absolute;top:-9999px;width:100px;height:50px;overflow-x:scroll;visibility:hidden'
  document.body.appendChild(probe)
  document.documentElement.style.setProperty('--scrollbar-taken', `${probe.offsetHeight - probe.clientHeight}px`)
  probe.remove()
}

/**
 * Marks the wide code blocks and tables under `root`: on each render, as a line still being written grows inside a box
 * that keeps its size, and when one changes size. Each block is observed once, until it leaves or `root` unmounts
 */
export function useWideBlocks(root: RefObject<HTMLElement | null>): void {
  const observed = useRef(new Set<Element>())
  useLayoutEffect(() => {
    const el = root.current
    if (!el || typeof ResizeObserver === 'undefined') return
    measureScrollbar()
    shared ??= new ResizeObserver((entries) => entries.forEach((e) => markWide(e.target)))
    for (const b of el.querySelectorAll('pre, table')) {
      markWide(b)
      if (observed.current.has(b)) continue
      observed.current.add(b)
      shared.observe(b)
    }
    for (const b of observed.current) {
      if (b.isConnected) continue
      shared.unobserve(b)
      observed.current.delete(b)
    }
  })
  useLayoutEffect(() => {
    const blocks = observed.current
    return () => {
      for (const b of blocks) shared?.unobserve(b)
      blocks.clear()
    }
  }, [])
}
