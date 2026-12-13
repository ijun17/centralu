/** A wheel WebKit scrolls nothing for: a grid conversation just turned scroller by the pointer (#2792, design-system.md §7) */

/** Longer than the window measured (dropped after a 2-frame rest, applied after 60 frames) */
const ARRIVAL_WINDOW_MS = 1000
const CHECK_FRAMES = 4
const LINE_PX = 16

const scrollable = (v: string) => v === 'auto' || v === 'scroll'

/** Whether a box between the wheel's target and the conversation could scroll the way the wheel points */
function innerTakes(from: EventTarget | null, el: HTMLElement, dy: number): boolean {
  for (let n = from instanceof Element ? from : null; n && n !== el; n = n.parentElement) {
    if (n.scrollHeight <= n.clientHeight || !scrollable(getComputedStyle(n).overflowY)) continue
    if (dy < 0 ? n.scrollTop > 0 : n.scrollTop + n.clientHeight < n.scrollHeight - 1) return true
  }
  return false
}

/**
 * When the view has not moved four frames after the wheel, applies its distance. A wheel the browser scrolled for (any
 * scroll event in between), one a box inside could take, and one pointing past the edge are left alone: nothing scrolls twice
 */
export function catchDroppedWheel(el: HTMLElement, e: WheelEvent, arrivedAt: number): void {
  if (e.defaultPrevented || e.ctrlKey || performance.now() - arrivedAt > ARRIVAL_WINDOW_MS) return
  const dy = e.deltaMode === 1 ? e.deltaY * LINE_PX : e.deltaMode === 2 ? e.deltaY * el.clientHeight : e.deltaY
  if (dy === 0 || innerTakes(e.target, el, dy)) return
  let scrolled = false
  const onScroll = () => {
    scrolled = true
  }
  el.addEventListener('scroll', onScroll, { passive: true })
  let frames = 0
  const check = () => {
    if (++frames < CHECK_FRAMES) return void requestAnimationFrame(check)
    el.removeEventListener('scroll', onScroll)
    if (scrolled) return
    const atEdge = dy < 0 ? el.scrollTop <= 0 : el.scrollTop + el.clientHeight >= el.scrollHeight - 1
    if (!atEdge) el.scrollBy({ top: dy })
  }
  requestAnimationFrame(check)
}
