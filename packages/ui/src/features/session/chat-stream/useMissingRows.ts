import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { GAP_ROW } from '../../../store/historyGap.js'
import { useStore, type ChatItem } from '../../../store/store.js'
import { anchorAt, isAtEnd } from '../scroll.js'

const MEASURING_FRAMES = 10

export function useMissingRows({
  sessionId,
  scrollRef,
  chat,
  virtualizer,
  stickToBottom,
  stillLanding,
  knownTop,
}: {
  sessionId: string
  scrollRef: RefObject<HTMLDivElement | null>
  chat: ChatItem[]
  virtualizer: Virtualizer<HTMLDivElement, Element>
  stickToBottom: RefObject<boolean>
  stillLanding: RefObject<boolean>
  knownTop: RefObject<number>
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const reading = useRef<{ seq: number; bottom: number; inGap: boolean } | null>(null)
  const loads = useRef(0)

  const listTop = () => (listRef.current?.getBoundingClientRect().top ?? 0) - (scrollRef.current?.getBoundingClientRect().top ?? 0)
  const bottomOf = (seq: number): number | null => {
    const row = virtualizer.measurementsCache[chat.findIndex((it) => it.seq === seq)]
    return row ? listTop() + row.end : null
  }
  const readsBelowLine = (inGap: boolean) => ((inGap ? bottomOf(GAP_ROW.seq) : listTop()) ?? 0) < (scrollRef.current?.clientHeight ?? 0) / 2

  const noteTop = () => {
    knownTop.current = scrollRef.current?.scrollTop ?? 0
  }

  const noteReading = (inGap: boolean) => {
    noteTop()
    const top = listTop()
    const line = readsBelowLine(inGap) ? (inGap ? bottomOf(GAP_ROW.seq) : top) : null
    const row = anchorAt(Math.max(0, line ?? 0) - top, virtualizer.measurementsCache, chat)
    const bottom = row && bottomOf(row.seq)
    reading.current = row && bottom !== null ? { seq: row.seq, bottom, inGap } : null
  }

  useEffect(() => {
    reading.current = null
  }, [sessionId])

  useLayoutEffect(() => {
    const el = scrollRef.current
    const held = reading.current
    if (!el || !held || stickToBottom.current || stillLanding.current) return
    const bottom = bottomOf(held.seq)
    if (bottom === null) return
    const lowered = knownTop.current - el.scrollTop
    const cutByEnd = lowered > 0 && isAtEnd(el)
    const unseenUp = cutByEnd ? 0 : lowered
    noteTop()
    if (Math.abs(bottom - held.bottom) < 1) return
    if (unseenUp > el.clientHeight) return onScroll()
    held.bottom += unseenUp
    el.scrollTop += bottom - held.bottom
    noteTop()
  })

  const onScroll = () => {
    const held = reading.current
    if (!held) return
    if (useStore.getState().history[sessionId]?.loading) return noteReading(held.inGap)
    noteTop()
    const bottom = bottomOf(held.seq)
    reading.current = bottom === null || bottom > (scrollRef.current?.clientHeight ?? 0) ? null : { ...held, bottom }
  }

  const load = async (inGap: boolean) => {
    if (useStore.getState().history[sessionId]?.loading) return
    const mine = ++loads.current
    noteReading(inGap)
    await useStore.getState().loadOlder(sessionId, inGap ? (readsBelowLine(true) ? 'before' : 'after') : undefined)
    for (let i = 0; i < MEASURING_FRAMES; i++) await new Promise(requestAnimationFrame)
    if (loads.current === mine) reading.current = null
  }

  return { listRef, onScroll, load }
}
