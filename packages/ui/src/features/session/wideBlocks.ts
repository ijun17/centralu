import { useLayoutEffect, useRef, type RefObject } from 'react'

let shared: ResizeObserver | null = null
let measured = false

function markWide(blocks: readonly Element[]): void {
  const read = blocks.map((el) => ({ el, wide: el.scrollWidth > el.clientWidth }))
  for (const { el, wide } of read) {
    el.toggleAttribute('data-wide', wide)
    if (wide) el.setAttribute('tabindex', '0')
    else el.removeAttribute('tabindex')
  }
}

function measureScrollbar(): void {
  if (measured) return
  measured = true
  const probe = document.createElement('div')
  probe.style.cssText = 'position:absolute;top:-9999px;width:100px;height:50px;overflow-x:scroll;visibility:hidden'
  document.body.appendChild(probe)
  document.documentElement.style.setProperty('--scrollbar-taken', `${probe.offsetHeight - probe.clientHeight}px`)
  probe.remove()
}

export function useWideBlocks(root: RefObject<HTMLElement | null>): void {
  const observed = useRef(new Set<Element>())
  useLayoutEffect(() => {
    const el = root.current
    if (!el || typeof ResizeObserver === 'undefined') return
    measureScrollbar()
    shared ??= new ResizeObserver((entries) => markWide(entries.map((e) => e.target)))
    const blocks = [...el.querySelectorAll('pre, table')]
    markWide(blocks)
    for (const b of blocks) {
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
