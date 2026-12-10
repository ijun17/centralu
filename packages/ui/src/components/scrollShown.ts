/**
 * When a scrollbar shows (docs/design-system.md §7): while the pointer is over its scroller (`data-pointer-over`), or for
 * SCROLL_SHOW_MS after a scroll the person caused (`data-scrolling`), both marked here on the scroller and read by the
 * native bars (index.css) and `OverlayScrollbar`. Marks, not CSS `:hover`: Chromium repaints a custom bar when its
 * scroller's attribute changes, not when only its hover does (measured in Playwright's Chromium, 2026-12-11).
 */
const SCROLL_SHOW_MS = 1000

/** A scroll this soon after the person's input is theirs (a wheel's momentum sends wheel events; a key's scroll follows at once); later, code scrolled (the conversation following an answer) */
const INPUT_MS = 500

export const SCROLLING_ATTR = 'data-scrolling'
const OVER_ATTR = 'data-pointer-over'

/** Typing into a field scrolls nothing of its own, while the conversation it sits under may follow an answer by code */
const typing = (e: Event): boolean => e.type === 'keydown' && e.target instanceof Element && !!e.target.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')

function mark(el: Element, attr: string): void {
  if (!el.hasAttribute(attr)) el.setAttribute(attr, '')
}

/** Whether `el` scrolls now: it holds more than it shows, on an axis whose overflow scrolls */
function scrolls(win: Window, el: Element): boolean {
  const y = el.scrollHeight > el.clientHeight
  const x = el.scrollWidth > el.clientWidth
  if (!x && !y) return false
  const style = win.getComputedStyle(el)
  const scrollable = (v: string) => v === 'auto' || v === 'scroll'
  return (y && scrollable(style.overflowY)) || (x && scrollable(style.overflowX))
}

/** Installs the mark on `win`'s document; returns its removal */
export function markScrolling(win: Window): () => void {
  const doc = win.document
  let input = -Infinity
  const timers = new Map<Element, number>()
  const touched = (e: Event) => {
    // A drag holds a button down; a pointer only passing over scrolls nothing
    if (e.type === 'pointermove' && e instanceof MouseEvent && e.buttons === 0) return
    if (typing(e)) return
    input = win.performance.now()
    // A list that came to overflow under a pointer at rest was not a scroller when the pointer arrived
    if (e.type === 'wheel') pointAt(e.target)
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
  // Every scroller the pointer is inside, nested ones too, as `:hover` would hold them
  let under: Element[] = []
  const pointAt = (target: EventTarget | null) => {
    const now: Element[] = []
    for (let el = target instanceof Element ? target : null; el; el = el.parentElement) if (scrolls(win, el)) now.push(el)
    for (const el of under) if (!now.includes(el)) el.removeAttribute(OVER_ATTR)
    for (const el of now) mark(el, OVER_ATTR)
    under = now
  }
  const over = (e: Event) => pointAt(e.target)
  // Out of the window: relatedTarget is null
  const out = (e: Event) => e instanceof MouseEvent && e.relatedTarget === null && pointAt(null)
  const inputs = ['wheel', 'keydown', 'pointerdown', 'pointermove', 'touchmove']
  const opts = { capture: true, passive: true }
  for (const type of inputs) doc.addEventListener(type, touched, opts)
  doc.addEventListener('pointerover', over, opts)
  doc.addEventListener('pointerout', out, opts)
  // Scroll does not bubble: caught on the way down, from every scroller
  doc.addEventListener('scroll', scrolled, opts)
  return () => {
    for (const type of inputs) doc.removeEventListener(type, touched, opts)
    doc.removeEventListener('pointerover', over, opts)
    doc.removeEventListener('pointerout', out, opts)
    doc.removeEventListener('scroll', scrolled, opts)
    pointAt(null)
    for (const t of timers.values()) win.clearTimeout(t)
    timers.clear()
  }
}
