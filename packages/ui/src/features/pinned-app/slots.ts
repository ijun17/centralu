const slots = new Map<string, HTMLElement>()
const views = new Map<string, HTMLElement>()

function place(key: string): void {
  const view = views.get(key)
  const slot = slots.get(key)
  const block = view?.offsetParent as HTMLElement | null | undefined
  if (!view || !slot || !block || !slot.isConnected) return
  const b = block.getBoundingClientRect()
  const r = slot.getBoundingClientRect()
  const scale = Number(getComputedStyle(document.documentElement).getPropertyValue('--text-zoom')) || 1
  view.style.left = `${(r.left - b.left) / scale - block.clientLeft}px`
  view.style.top = `${(r.top - b.top) / scale - block.clientTop}px`
  view.style.width = `${r.width / scale}px`
  view.style.height = `${r.height / scale}px`
}

const FOCUSABLE = 'iframe, button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])'

let lastFocus: Element | null = null
let trackingFocus = false
function trackFocus(): void {
  if (trackingFocus || typeof document.addEventListener !== 'function') return
  trackingFocus = true
  document.addEventListener('focusin', () => (lastFocus = document.activeElement), true)
}

function slotFocused(key: string, slot: HTMLElement): void {
  const view = views.get(key)
  if (!view) return
  if (lastFocus && view.contains(lastFocus)) {
    const all = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0)
    const at = all.indexOf(slot)
    all[at - 1]?.focus()
    return
  }
  const inside = [...view.querySelectorAll<HTMLElement>(FOCUSABLE)].find((el) => el.getClientRects().length > 0)
  inside?.focus()
}

export function registerSlot(key: string, el: HTMLElement): () => void {
  slots.set(key, el)
  const ro = new ResizeObserver(() => place(key))
  ro.observe(el)
  place(key)
  trackFocus()
  const onFocus = () => slotFocused(key, el)
  el.addEventListener?.('focus', onFocus)
  return () => {
    ro.disconnect()
    el.removeEventListener?.('focus', onFocus)
    if (slots.get(key) === el) slots.delete(key)
  }
}

export function registerSlottedView(key: string, el: HTMLElement): () => void {
  views.set(key, el)
  place(key)
  return () => {
    if (views.get(key) === el) views.delete(key)
    for (const p of ['left', 'top', 'width', 'height'] as const) el.style[p] = ''
  }
}

export function placeSlots(): void {
  for (const key of views.keys()) place(key)
}
