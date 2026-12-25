import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import { GAP_ROW } from '../../../store/historyGap.js'
import { useStore, type ChatItem } from '../../../store/store.js'

const MEASURING_FRAMES = 10

type RowInView = { sessionId: string; seq: number; top: number }

export function useMissingRows({
  sessionId,
  scrollRef,
  chat,
  virtualizer,
  stickToBottom,
}: {
  sessionId: string
  scrollRef: RefObject<HTMLDivElement | null>
  chat: ChatItem[]
  virtualizer: Virtualizer<HTMLDivElement, Element>
  stickToBottom: RefObject<boolean>
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const held = useRef<{ seq: number | null } | null>(null)
  const loads = useRef(0)
  const loading = useStore((s) => s.history[sessionId]?.loading ?? false)
  const drawn = virtualizer.getVirtualItems()
  const lineAt = drawn.findIndex((row) => chat[row.index] === GAP_ROW)
  const line = drawn[lineAt]

  const hold = useCallback(
    (row: { seq: null } | null) => {
      held.current = row
      virtualizer.shouldAdjustScrollPositionOnItemSizeChange = row ? () => false : undefined
    },
    [virtualizer],
  )
  useEffect(() => hold(null), [sessionId, hold])

  const viewHeight = () => scrollRef.current?.clientHeight ?? 0
  const listTop = () => (listRef.current?.getBoundingClientRect().top ?? 0) - (scrollRef.current?.getBoundingClientRect().top ?? 0)
  const readsBelowLine = () => !line || listTop() + line.end < viewHeight() / 2

  const rowBefore = (): RowInView | null => {
    if (!held.current || stickToBottom.current) return null
    const { seq: heldSeq } = held.current
    const top = listTop()
    const beginsInView = (row: VirtualItem) => top + row.start >= 0 && top + row.start < viewHeight()
    const side = readsBelowLine() ? drawn.slice(lineAt + 1) : drawn.slice(0, lineAt)
    const row =
      (loading ? undefined : drawn.find((r) => chat[r.index]?.seq === heldSeq && beginsInView(r))) ??
      side.find(beginsInView) ??
      side.findLast((r) => top + r.start < 0) ??
      side[0]
    const seq = row && chat[row.index]?.seq
    if (seq === undefined) return null
    held.current = { seq }
    return { sessionId, seq, top: top + row.start }
  }

  const keepRow = (before: RowInView | null) => {
    const el = scrollRef.current
    if (!el || before?.sessionId !== sessionId) return
    const row = virtualizer.measurementsCache[chat.findIndex((it) => it.seq === before.seq)]
    const moved = row ? listTop() + row.start - before.top : 0
    if (moved !== 0) el.scrollTop += moved
  }

  const load = async (inGap: boolean) => {
    if (useStore.getState().history[sessionId]?.loading) return
    const mine = ++loads.current
    hold({ seq: null })
    await useStore.getState().loadOlder(sessionId, inGap ? (readsBelowLine() ? 'before' : 'after') : undefined)
    for (let i = 0; i < MEASURING_FRAMES; i++) await new Promise(requestAnimationFrame)
    if (loads.current === mine) hold(null)
  }

  return { listRef, load, rowBefore, keepRow }
}
