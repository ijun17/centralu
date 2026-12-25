import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { GAP_ROW } from '../../../store/historyGap.js'
import { useStore, type ChatItem } from '../../../store/store.js'

const MEASURING_FRAMES = 10

type HeldRow = { seq: number | undefined; start: number; end: number }
type RowInView = { sessionId: string; seq: number | undefined; top: number }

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
  const held = useRef<{ row?: HeldRow | undefined } | null>(null)
  const loads = useRef(0)
  const loading = useStore((s) => s.history[sessionId]?.loading ?? false)
  const drawn = virtualizer.getVirtualItems()
  const lineAt = drawn.findIndex((row) => chat[row.index] === GAP_ROW)
  const line = drawn[lineAt]

  const hold = useCallback(
    (on: boolean) => {
      held.current = on ? {} : null
      virtualizer.shouldAdjustScrollPositionOnItemSizeChange = on ? () => false : undefined
    },
    [virtualizer],
  )
  useEffect(() => hold(false), [sessionId, hold])

  const viewHeight = () => scrollRef.current?.clientHeight ?? 0
  const listTop = () => (listRef.current?.getBoundingClientRect().top ?? 0) - (scrollRef.current?.getBoundingClientRect().top ?? 0)
  const readsBelowLine = () => !line || listTop() + line.end < viewHeight() / 2

  const rowBefore = (): RowInView | null => {
    if (!held.current) return null
    const { row: kept } = held.current
    const top = listTop()
    const beginsInView = ({ start }: { start: number }) => top + start >= 0 && top + start < viewHeight()
    const isInView = ({ start, end }: HeldRow) => top + end > 0 && top + start < viewHeight()
    const rows = drawn.map(({ index, start, end }) => ({ seq: chat[index]?.seq, start, end }))
    const side = readsBelowLine() ? rows.slice(lineAt + 1) : rows.slice(0, lineAt)
    const known = kept && !loading ? [kept, ...side] : side
    const row = known.find(beginsInView) ?? known.find(isInView) ?? side.findLast(({ start }) => top + start < 0) ?? side[0]
    return row ? { sessionId, seq: row.seq, top: top + row.start } : null
  }

  const keepRow = (before: RowInView | null) => {
    const el = scrollRef.current
    if (!el || !held.current || before?.sessionId !== sessionId) return
    const row = virtualizer.measurementsCache[chat.findIndex((it) => it.seq === before.seq)]
    held.current.row = row && { seq: before.seq, start: row.start, end: row.end }
    const moved = row ? listTop() + row.start - before.top : 0
    if (moved !== 0 && !stickToBottom.current) el.scrollTop += moved
  }

  const load = async (inGap: boolean) => {
    if (useStore.getState().history[sessionId]?.loading) return
    const mine = ++loads.current
    hold(true)
    await useStore.getState().loadOlder(sessionId, inGap ? (readsBelowLine() ? 'before' : 'after') : undefined)
    for (let i = 0; i < MEASURING_FRAMES; i++) await new Promise(requestAnimationFrame)
    if (loads.current === mine) hold(false)
  }

  return { listRef, load, rowBefore, keepRow }
}
