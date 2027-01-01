import { useCallback, useLayoutEffect, useReducer, useRef, type RefObject } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { GAP_ROW, missingAt } from '../../../store/historyGap.js'
import { useStore, type ChatItem } from '../../../store/store.js'

type Kept = { lastSeq: number | undefined; end: number }

const AT_END: Kept = { lastSeq: undefined, end: -1e9 }

const rangeLoaded = (sessionId: string, inGap: boolean) => Object.values(missingAt(useStore.getState(), sessionId, inGap ? 'gap' : 'top') ?? {}).join()

export function useMissingRows({
  sessionId,
  scrollRef,
  chat,
  virtualizer,
  atEnd,
}: {
  sessionId: string
  scrollRef: RefObject<HTMLDivElement | null>
  chat: ChatItem[]
  virtualizer: Virtualizer<HTMLDivElement, Element>
  atEnd: () => boolean
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const asked = useRef<{ inGap: boolean; range: string } | null>(null)
  const kept = useRef<Kept | null>(null)
  const [, drawAgain] = useReducer((times: number) => times + 1, 0)
  const drawn = virtualizer.getVirtualItems()
  const lineEnd = virtualizer.measurementsCache[chat.indexOf(GAP_ROW)]?.end ?? 0

  const keepEnd = useCallback(
    (next: Kept | null) => {
      kept.current = next
      virtualizer.shouldAdjustScrollPositionOnItemSizeChange = next === null ? undefined : () => false
    },
    [virtualizer],
  )
  const empty = chat.length === 0
  useLayoutEffect(() => {
    asked.current = null
    keepEnd(!empty && atEnd() ? AT_END : null)
    drawAgain()
  }, [sessionId, empty, atEnd, keepEnd])

  const inView = (edge: 'top' | 'bottom') => (listRef.current?.getBoundingClientRect()[edge] ?? 0) - (scrollRef.current?.getBoundingClientRect().top ?? 0)
  const heightDrawn = (index: number) => listRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.offsetHeight
  const endInView = (lastSeq: number | undefined) => {
    const last = virtualizer.measurementsCache[chat.findLastIndex(({ seq }) => seq === lastSeq)]
    return inView('bottom') - (last ? virtualizer.getTotalSize() - last.end : 0)
  }
  const readsBelowLine = () => inView('top') + lineEnd < (scrollRef.current?.clientHeight ?? 0) / 2

  const beforeCommit = () => {
    const load = asked.current
    if (!load || rangeLoaded(sessionId, load.inGap) === load.range) return
    asked.current = null
    if (!atEnd() && (!load.inGap || readsBelowLine())) keepEnd({ lastSeq: chat.at(-1)?.seq, end: inView('bottom') })
  }

  const afterCommit = () => {
    const el = scrollRef.current
    if (!el || kept.current === null) return
    const from = virtualizer.scrollOffset
    el.scrollTop += endInView(kept.current.lastSeq) - kept.current.end
    virtualizer.scrollOffset = el.scrollTop
    let settled = el.scrollTop === from
    for (const { index, size } of drawn) {
      const height = heightDrawn(index) || size
      if (height === size) continue
      virtualizer.resizeItem(index, height)
      settled = false
    }
    if (settled) keepEnd(null)
    else drawAgain()
  }

  const load = async (inGap: boolean) => {
    if (useStore.getState().history[sessionId]?.loading) return
    const mine = { inGap, range: rangeLoaded(sessionId, inGap) }
    asked.current = mine
    try {
      await useStore.getState().loadOlder(sessionId, inGap ? (readsBelowLine() ? 'before' : 'after') : undefined)
    } finally {
      await new Promise(requestAnimationFrame)
      if (asked.current === mine) asked.current = null
    }
  }

  return { listRef, load, beforeCommit, afterCommit }
}
