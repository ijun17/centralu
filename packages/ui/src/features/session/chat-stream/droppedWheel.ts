const ARRIVAL_WINDOW_MS = 1000
const CHECK_FRAMES = 4
const LINE_PX = 16

const scrollable = (v: string) => v === 'auto' || v === 'scroll'

function innerTakes(from: EventTarget | null, el: HTMLElement, dy: number): boolean {
  for (let n = from instanceof Element ? from : null; n && n !== el; n = n.parentElement) {
    if (n.scrollHeight <= n.clientHeight || !scrollable(getComputedStyle(n).overflowY)) continue
    if (dy < 0 ? n.scrollTop > 0 : n.scrollTop + n.clientHeight < n.scrollHeight - 1) return true
  }
  return false
}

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
