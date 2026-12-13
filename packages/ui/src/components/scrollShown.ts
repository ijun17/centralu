/**
 * When a scrollbar shows (docs/design-system.md §7): while the pointer is over the bar's own lane (`data-bar-over`), or for
 * SCROLL_SHOW_MS after a scroll the person caused (`data-scrolling`), never for the pointer over the content (owner,
 * 2026-12-13). Both are marked here on the scroller and read by the native bars (index.css) and `OverlayScrollbar`. Marks,
 * not CSS `:hover`: Chromium repaints a custom bar when its scroller's attribute changes, not when only its hover does
 * (measured in Playwright's Chromium, 2026-12-11).
 */
const SCROLL_SHOW_MS = 1000

/** A scroll this soon after the person's input is theirs (a wheel's momentum sends wheel events; a key's scroll follows at once); later, code scrolled (the conversation following an answer) */
const INPUT_MS = 500

export const SCROLLING_ATTR = 'data-scrolling'
export const BAR_OVER_ATTR = 'data-bar-over'

export type Box = { left: number; top: number; right: number; bottom: number }

/**
 * Whether a point is on a scroller's bar: `inner` is the box inside its borders, `barX` the width its vertical bar takes
 * at the right, `barY` the height its horizontal bar takes at the bottom (0 for none). Edges in, far edges out, as a
 * pointer is hit-tested
 */
export function onBar(x: number, y: number, inner: Box, barX: number, barY: number): boolean {
  if (x < inner.left || x >= inner.right || y < inner.top || y >= inner.bottom) return false
  return (barX > 0 && x >= inner.right - barX) || (barY > 0 && y >= inner.bottom - barY)
}

/** The drawn bars' lanes (`OverlayScrollbar`), by their scroller, and back: their scroller hides its own bar */
const lanes = new Map<Element, Element>()
const scrollerOfLane = new Map<Element, Element>()

/** A drawn bar's lane over `scroller`: the pointer on it counts as on the scroller's bar. Returns its removal */
export function registerBarLane(scroller: Element, lane: Element): () => void {
  lanes.set(scroller, lane)
  scrollerOfLane.set(lane, scroller)
  return () => {
    if (lanes.get(scroller) === lane) lanes.delete(scroller)
    scrollerOfLane.delete(lane)
  }
}

/** Whether the point is on `el`'s bar: a drawn bar's lane over the scroller's height, or the room a native bar takes */
function onBarOf(win: Window, el: Element, x: number, y: number): boolean {
  const r = el.getBoundingClientRect()
  const lane = lanes.get(el)
  if (lane) {
    const l = lane.getBoundingClientRect()
    return onBar(x, y, { left: l.left, right: l.right, top: r.top, bottom: r.bottom }, l.width, 0)
  }
  // Most of the ancestors take no room beyond their client box: no style to read for them
  if (!(el instanceof HTMLElement) || (el.offsetWidth === el.clientWidth && el.offsetHeight === el.clientHeight)) return false
  const s = win.getComputedStyle(el)
  // Only a box that scrolls on that axis has a bar there; an inline one's client box is empty, not a bar
  const scrolling = (v: string) => v === 'auto' || v === 'scroll'
  const [bl, br, bt, bb] = [s.borderLeftWidth, s.borderRightWidth, s.borderTopWidth, s.borderBottomWidth].map((v) => parseFloat(v) || 0) as [number, number, number, number]
  const barX = scrolling(s.overflowY) ? el.offsetWidth - el.clientWidth - bl - br : 0
  const barY = scrolling(s.overflowX) ? el.offsetHeight - el.clientHeight - bt - bb : 0
  if (barX <= 0 && barY <= 0) return false
  return onBar(x, y, { left: r.left + bl, right: r.right - br, top: r.top + bt, bottom: r.bottom - bb }, barX, barY)
}

/** Typing into a field scrolls nothing of its own, while the conversation it sits under may follow an answer by code */
const typing = (e: Event): boolean => e.type === 'keydown' && e.target instanceof Element && !!e.target.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')

function mark(el: Element, attr: string): void {
  if (!el.hasAttribute(attr)) el.setAttribute(attr, '')
}

/** Installs the marks on `win`'s document; returns their removal */
export function markScrolling(win: Window): () => void {
  const doc = win.document
  let input = -Infinity
  const timers = new Map<Element, number>()
  const touched = (e: Event) => {
    // A drag holds a button down; a pointer only passing over scrolls nothing
    if (e.type === 'pointermove' && e instanceof MouseEvent && e.buttons === 0) return
    if (typing(e)) return
    input = win.performance.now()
  }
  const scrolled = (e: Event) => {
    if (win.performance.now() - input > INPUT_MS) return
    const el = e.target === doc ? doc.scrollingElement : e.target
    if (!(el instanceof Element)) return
    mark(el, SCROLLING_ATTR)
    win.clearTimeout(timers.get(el))
    timers.set(
      el,
      win.setTimeout(() => {
        el.removeAttribute(SCROLLING_ATTR)
        timers.delete(el)
      }, SCROLL_SHOW_MS),
    )
  }

  // The one scroller whose bar the pointer is on; a press on it holds the mark until the button is let go, so a thumb
  // dragged off its lane stays shown
  let over: Element | null = null
  let held = false
  const setOver = (el: Element | null) => {
    if (el === over) return
    over?.removeAttribute(BAR_OVER_ATTR)
    if (el) mark(el, BAR_OVER_ATTR)
    over = el
  }
  // From the element under the pointer up: a native bar is part of its scroller, a drawn bar's lane names its scroller
  const barAt = (target: EventTarget | null, x: number, y: number): Element | null => {
    const start = target instanceof Element ? target : null
    const lane = start?.closest('[data-bar-lane]')
    // A thumb that holds the pointer (a drag's capture) is the target wherever the pointer is: the place still decides
    const fromLane = lane ? scrollerOfLane.get(lane) : undefined
    if (fromLane) return onBarOf(win, fromLane, x, y) ? fromLane : null
    for (let el = start; el; el = el.parentElement) if (onBarOf(win, el, x, y)) return el
    return null
  }
  // One look a frame, at the pointer's latest place
  let pending: { target: EventTarget | null; x: number; y: number } | null = null
  let frame = 0
  const look = () => {
    frame = 0
    const p = pending
    pending = null
    if (p && !held) setOver(barAt(p.target, p.x, p.y))
  }
  const moved = (e: Event) => {
    if (!(e instanceof MouseEvent)) return
    pending = { target: e.target, x: e.clientX, y: e.clientY }
    if (!frame) frame = win.requestAnimationFrame(look)
  }
  const pressed = (e: Event) => {
    if (over && e instanceof MouseEvent && e.button === 0) held = true
  }
  const released = (e: Event) => {
    held = false
    moved(e)
  }
  // Out of the window: relatedTarget is null
  const out = (e: Event) => {
    if (e instanceof MouseEvent && e.relatedTarget === null && !held) setOver(null)
  }
  const inputs = ['wheel', 'keydown', 'pointerdown', 'pointermove', 'touchmove']
  const opts = { capture: true, passive: true }
  for (const type of inputs) doc.addEventListener(type, touched, opts)
  // A list that came to overflow under a pointer at rest has a bar only once it scrolls: the wheel looks again
  for (const type of ['pointermove', 'wheel']) doc.addEventListener(type, moved, opts)
  doc.addEventListener('pointerdown', pressed, opts)
  for (const type of ['pointerup', 'pointercancel']) doc.addEventListener(type, released, opts)
  doc.addEventListener('pointerout', out, opts)
  // Scroll does not bubble: caught on the way down, from every scroller
  doc.addEventListener('scroll', scrolled, opts)
  return () => {
    for (const type of inputs) doc.removeEventListener(type, touched, opts)
    for (const type of ['pointermove', 'wheel']) doc.removeEventListener(type, moved, opts)
    doc.removeEventListener('pointerdown', pressed, opts)
    for (const type of ['pointerup', 'pointercancel']) doc.removeEventListener(type, released, opts)
    doc.removeEventListener('pointerout', out, opts)
    doc.removeEventListener('scroll', scrolled, opts)
    if (frame) win.cancelAnimationFrame(frame)
    held = false
    setOver(null)
    for (const t of timers.values()) win.clearTimeout(t)
    timers.clear()
  }
}
