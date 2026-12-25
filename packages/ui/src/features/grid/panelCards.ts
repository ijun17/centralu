import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import { dropsLeft, moveTo } from '../sidebar/reorder.js'

function leaveUnseenOutOfPicture(card: HTMLElement) {
  const seen = card.getBoundingClientRect()
  const unseen = [...card.querySelectorAll<HTMLElement>('[data-index], [data-sized-rows] ~ *')].filter((el) => {
    const r = el.getBoundingClientRect()
    return r.top >= seen.bottom || (r.bottom <= seen.top && el.dataset.index !== undefined)
  })
  for (const el of unseen) el.style.display = 'none'
  requestAnimationFrame(() => unseen.forEach((el) => el.style.removeProperty('display')))
}

function usePanelCards() {
  const cards = useRef(new Map<string, HTMLDivElement>())
  const scrolls = useRef(new Map<string, number>())

  useLayoutEffect(() => {
    if (scrolls.current.size === 0) return
    for (const [id, top] of scrolls.current) {
      const sc = cards.current.get(id)?.querySelector('[data-testid="chat-stream"]')
      if (sc && sc.scrollTop !== top) sc.scrollTop = top
    }
    scrolls.current.clear()
  })

  const cardOf = useCallback((id: string): HTMLDivElement | undefined => cards.current.get(id), [])
  const place = useCallback(
    (id: string) => (el: HTMLDivElement | null) => {
      if (el) cards.current.set(id, el)
      else cards.current.delete(id)
    },
    [],
  )
  const snapshotScroll = useCallback(() => {
    scrolls.current.clear()
    for (const [id, el] of cards.current) {
      const sc = el.querySelector('[data-testid="chat-stream"]')
      if (sc) scrolls.current.set(id, sc.scrollTop)
    }
  }, [])
  const liftPanel = useCallback((id: string, e: DragEvent<HTMLElement>) => {
    const card = cards.current.get(id)
    if (card) {
      const r = card.getBoundingClientRect()
      leaveUnseenOutOfPicture(card)
      e.dataTransfer.setDragImage(card, e.clientX - r.left, e.clientY - r.top)
    }
  }, [])

  return {
    cardOf,
    place,
    snapshotScroll,
    liftPanel,
  }
}

export function panelClass(dragged: boolean): string {
  return `cc-panel relative isolate flex min-h-0 flex-col overflow-hidden rounded-lg border border-line-panel bg-surface-floor transition-opacity ${
    dragged ? 'opacity-40' : ''
  }`
}

export function usePanelDrag() {
  const cards = usePanelCards()
  const { snapshotScroll } = cards
  const [over, setOver] = useState<{ id: string; before: boolean } | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)

  useEffect(() => {
    const end = () => setOver(null)
    document.addEventListener('dragend', end)
    return () => document.removeEventListener('dragend', end)
  }, [])

  return {
    ...cards,
    dragging,
    setDragging,
    clearOver: () => setOver(null),
    previewOf: (visible: readonly string[]): string[] | null =>
      dragging && over ? moveTo(visible, dragging, over.id, over.before) : null,
    dropMark: (id: string) => (over?.id === id ? (over.before ? 'before' : 'after') : undefined),
    aim: (id: string, e: DragEvent<HTMLElement>) => {
      if (dragging === id) return
      const before = dropsLeft(e.currentTarget.getBoundingClientRect(), e.clientX)
      if (over?.id === id && over.before === before) return
      setOver({ id, before })
    },
    clearDrag: () => {
      setOver(null)
      setDragging(null)
    },
    endDrag: () => {
      snapshotScroll()
      setOver(null)
      setDragging(null)
    },
  }
}
