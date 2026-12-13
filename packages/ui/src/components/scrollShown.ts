const SCROLL_SHOW_MS = 1000

const INPUT_MS = 500

export const SCROLLING_ATTR = 'data-scrolling'
export const BAR_OVER_ATTR = 'data-bar-over'

type Box = { left: number; top: number; right: number; bottom: number }

export function onBar(x: number, y: number, inner: Box, barX: number, barY: number): boolean {
  if (x < inner.left || x >= inner.right || y < inner.top || y >= inner.bottom) return false
  return (barX > 0 && x >= inner.right - barX) || (barY > 0 && y >= inner.bottom - barY)
}

const lanes = new Map<Element, Element>()
const scrollerOfLane = new Map<Element, Element>()

export function registerBarLane(scroller: Element, lane: Element): () => void {
  lanes.set(scroller, lane)
  scrollerOfLane.set(lane, scroller)
  return () => {
    if (lanes.get(scroller) === lane) lanes.delete(scroller)
    scrollerOfLane.delete(lane)
  }
}

function onBarOf(win: Window, el: Element, x: number, y: number): boolean {
  const lane = lanes.get(el)
  if (lane) {
    const r = el.getBoundingClientRect()
    const l = lane.getBoundingClientRect()
    return onBar(x, y, { left: l.left, right: l.right, top: r.top, bottom: r.bottom }, l.width, 0)
  }
  if (el === win.document.scrollingElement) {
    return onBar(x, y, { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight }, win.innerWidth - el.clientWidth, win.innerHeight - el.clientHeight)
  }
  if (!(el instanceof HTMLElement) || (el.offsetWidth === el.clientWidth && el.offsetHeight === el.clientHeight) || (el.clientWidth === 0 && el.clientHeight === 0)) return false
  const r = el.getBoundingClientRect()
  const s = win.getComputedStyle(el)
  const scrolling = (v: string) => v === 'auto' || v === 'scroll'
  const px = (v: string) => parseFloat(v) || 0
  const [bl, br, bt, bb] = [px(s.borderLeftWidth), px(s.borderRightWidth), px(s.borderTopWidth), px(s.borderBottomWidth)]
  const barX = scrolling(s.overflowY) ? el.offsetWidth - el.clientWidth - bl - br : 0
  const barY = scrolling(s.overflowX) ? el.offsetHeight - el.clientHeight - bt - bb : 0
  if (barX <= 0 && barY <= 0) return false
  return onBar(x, y, { left: r.left + bl, right: r.right - br, top: r.top + bt, bottom: r.bottom - bb }, barX, barY)
}

const typing = (e: Event): boolean => e.type === 'keydown' && e.target instanceof Element && !!e.target.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')

function mark(el: Element, attr: string): void {
  if (!el.hasAttribute(attr)) el.setAttribute(attr, '')
}

export function markScrolling(win: Window): () => void {
  const doc = win.document
  let input = -Infinity
  const timers = new Map<Element, number>()
  const touched = (e: Event) => {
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

  let over: Element | null = null
  let held = false
  const setOver = (el: Element | null) => {
    if (el === over) return
    over?.removeAttribute(BAR_OVER_ATTR)
    if (el) mark(el, BAR_OVER_ATTR)
    over = el
  }
  const barAt = (target: EventTarget | null, x: number, y: number): Element | null => {
    const start = target instanceof Element ? target : null
    const lane = start?.closest('[data-bar-lane]')
    const fromLane = lane ? scrollerOfLane.get(lane) : undefined
    if (fromLane) return onBarOf(win, fromLane, x, y) ? fromLane : null
    for (let el = start; el; el = el.parentElement) if (onBarOf(win, el, x, y)) return el
    return null
  }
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
    if (e.type === 'pointermove' && e.buttons === 0) held = false
    pending = { target: e.target, x: e.clientX, y: e.clientY }
    if (!frame) frame = win.requestAnimationFrame(look)
  }
  const pressed = (e: Event) => {
    if (!(e instanceof MouseEvent) || e.button !== 0) return
    setOver(barAt(e.target, e.clientX, e.clientY))
    if (over) held = true
  }
  const released = (e: Event) => {
    held = false
    moved(e)
  }
  const blurred = () => {
    held = false
  }
  const out = (e: Event) => {
    if (e instanceof MouseEvent && e.relatedTarget === null && !held) setOver(null)
  }
  const inputs = ['wheel', 'keydown', 'pointerdown', 'pointermove', 'touchmove']
  const opts = { capture: true, passive: true }
  for (const type of inputs) doc.addEventListener(type, touched, opts)
  for (const type of ['pointermove', 'wheel']) doc.addEventListener(type, moved, opts)
  doc.addEventListener('pointerdown', pressed, opts)
  for (const type of ['pointerup', 'pointercancel']) doc.addEventListener(type, released, opts)
  doc.addEventListener('pointerout', out, opts)
  win.addEventListener('blur', blurred)
  doc.addEventListener('scroll', scrolled, opts)
  return () => {
    for (const type of inputs) doc.removeEventListener(type, touched, opts)
    for (const type of ['pointermove', 'wheel']) doc.removeEventListener(type, moved, opts)
    doc.removeEventListener('pointerdown', pressed, opts)
    for (const type of ['pointerup', 'pointercancel']) doc.removeEventListener(type, released, opts)
    doc.removeEventListener('pointerout', out, opts)
    win.removeEventListener('blur', blurred)
    doc.removeEventListener('scroll', scrolled, opts)
    if (frame) win.cancelAnimationFrame(frame)
    held = false
    setOver(null)
    for (const t of timers.values()) win.clearTimeout(t)
    timers.clear()
  }
}
