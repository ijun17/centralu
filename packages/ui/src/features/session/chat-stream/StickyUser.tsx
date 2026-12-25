import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { GAP_ROW } from '../../../store/historyGap.js'
import { useStore, type ChatItem } from '../../../store/store.js'
import { isRelayed, mineBubbleAttrs, mineBubbleLook } from '../chat-rows/bubbleLook.js'
import { FromArrowIcon } from '../../../components/icons.jsx'

const STICKY_FOLD_MS = 180

export function useStickyUser({
  sessionId,
  scrollRef,
  chat,
  virtualizer,
  folded = false,
}: {
  sessionId: string
  scrollRef: RefObject<HTMLDivElement | null>
  chat: ChatItem[]
  virtualizer: Virtualizer<HTMLDivElement, Element>
  folded?: boolean
}) {
  const [foundIndex, setStickyIndex] = useState<number | null>(null)
  const pinnedIndex = useRef<number | null>(null)
  const stickyRef = useRef<HTMLDivElement>(null)
  const scheduleStickyOverlap = useRef<() => void>(() => {})

  const syncSticky = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const top = el.scrollTop
    let found: number | null = null
    for (const m of virtualizer.measurementsCache) {
      if (m.end > top) break
      if (chat[m.index]?.kind === 'user' || chat[m.index] === GAP_ROW) found = m.index
    }
    if (found === pinnedIndex.current) return
    pinnedIndex.current = found
    setStickyIndex(found)
  }, [chat, virtualizer, scrollRef])

  useEffect(syncSticky, [syncSticky, chat.length])

  const belowGap = foundIndex !== null && chat[foundIndex] === GAP_ROW
  const heldIndex = belowGap ? null : foundIndex
  const askBeforeSeq = useStore((s) => {
    const held = s.history[sessionId]
    if (belowGap) return held?.gap?.before ?? null
    return heldIndex === null && held?.more ? held.oldestSeq : null
  })
  const askBefore = useStore((s) => s.askBefore[sessionId])
  useEffect(() => {
    if (askBeforeSeq !== null) void useStore.getState().loadAskBefore(sessionId, askBeforeSeq)
  }, [sessionId, askBeforeSeq])
  const asked = askBeforeSeq !== null && askBefore?.beforeSeq === askBeforeSeq ? askBefore.row : null
  const stickyIndex = heldIndex ?? (asked ? (foundIndex ?? -1) : null)

  const pinned = heldIndex !== null ? chat[heldIndex] : (asked ?? undefined)
  const pinnedText =
    pinned?.kind === 'user' ? pinned.text || (pinned.attachments?.map((a) => a.name).join(', ') ?? '') : null
  const stickyRelayed = pinned?.kind === 'user' && isRelayed(pinned)
  const stickyText = pinned?.kind === 'user' && pinnedText ? pinnedText : null
  const stickySource =
    pinned?.kind === 'user'
      ? pinned.from
        ? pinned.from.name
        : pinned.fromApp
          ? `${pinned.fromApp.name} mini app`
          : pinned.fromScript
            ? `script ${pinned.fromScript.credential}`
            : null
      : null

  const [stickyOpen, setStickyOpen] = useState(false)
  const [stickyObscured, setStickyObscured] = useState(false)
  const [stickyReturning, setStickyReturning] = useState(false)
  const wasStickyObscured = useRef(false)
  useEffect(() => {
    setStickyOpen(false)
    setStickyObscured(false)
    setStickyReturning(false)
    wasStickyObscured.current = false
  }, [stickyIndex, askBeforeSeq])

  const [stickyGone, setStickyGone] = useState(folded)
  useEffect(() => {
    if (!folded) {
      setStickyGone(false)
      return
    }
    const t = setTimeout(() => {
      setStickyGone(true)
      setStickyOpen(false)
    }, STICKY_FOLD_MS)
    return () => clearTimeout(t)
  }, [folded])
  const stickyCovers = stickyText !== null && (!folded || !stickyGone)

  const overlapFrame = useRef(0)
  const syncStickyOverlap = useCallback(() => {
    const stream = scrollRef.current
    const banner = stickyRef.current
    if (!stream || !banner || stickyIndex === null || stickyText === null) {
      setStickyObscured(false)
      return
    }
    const bannerRect = banner.getBoundingClientRect()
    const nextUser = [...stream.querySelectorAll<HTMLElement>('[data-index]')].find((row) => {
      const index = Number(row.dataset.index)
      return index > stickyIndex && chat[index]?.kind === 'user'
    })
    if (!nextUser) {
      setStickyObscured(false)
      return
    }
    const nextRect = nextUser.getBoundingClientRect()
    const covered = nextRect.top < bannerRect.bottom + 4 && nextRect.bottom > bannerRect.top
    setStickyObscured(covered)
  }, [chat, scrollRef, stickyIndex, stickyText])

  useLayoutEffect(() => {
    const schedule = () => {
      cancelAnimationFrame(overlapFrame.current)
      overlapFrame.current = requestAnimationFrame(syncStickyOverlap)
    }
    scheduleStickyOverlap.current = schedule
    schedule()
    return () => {
      cancelAnimationFrame(overlapFrame.current)
      scheduleStickyOverlap.current = () => {}
    }
  }, [syncStickyOverlap])

  useEffect(() => {
    const t = setTimeout(() => scheduleStickyOverlap.current(), STICKY_FOLD_MS + 20)
    return () => clearTimeout(t)
  }, [folded])

  useLayoutEffect(() => {
    if (stickyObscured) {
      wasStickyObscured.current = true
      setStickyReturning(false)
      return
    }
    if (wasStickyObscured.current) {
      wasStickyObscured.current = false
      setStickyReturning(true)
    }
  }, [stickyObscured])

  return {
    stickyIndex,
    stickyText,
    stickySource,
    stickyRelayed,
    syncSticky,
    scheduleStickyOverlap,
    stickyRef,
    stickyOpen,
    setStickyOpen,
    stickyObscured,
    stickyReturning,
    stickyFolded: folded,
    stickyCovers,
  }
}

export type StickyUserState = ReturnType<typeof useStickyUser>

export function StickyUser({ sticky }: { sticky: StickyUserState }) {
  const { stickyText, stickySource, stickyRelayed, stickyRef, stickyOpen, setStickyOpen, stickyObscured, stickyReturning, stickyFolded } =
    sticky
  if (stickyText === null) return null
  const said =
    stickySource === null ? (
      stickyText
    ) : (
      <>
        {stickySource} <FromArrowIcon /> {stickyText}
      </>
    )
  return (
    <div
      className={`sticky -top-[10px] z-10 -mx-4 mb-1 flex justify-end px-4 transition-[translate,opacity] duration-[180ms] ease-out motion-reduce:transition-[opacity] ${
        stickyFolded ? '-translate-y-[calc(100%+12px)] opacity-0 motion-reduce:translate-y-0' : 'translate-y-0 opacity-100'
      } ${stickyObscured || stickyFolded ? 'pointer-events-none' : ''}`}
      inert={stickyFolded}
      data-folded={stickyFolded ? 'true' : undefined}
      data-testid="sticky-user"
    >
      <div
        ref={stickyRef}
        className={`relative w-fit max-w-[75%] ${
          stickyObscured ? 'cc-hang-out-up pointer-events-none' : stickyReturning ? 'cc-hang-in-down' : 'cc-hang'
        }`}
        data-obscured={stickyObscured ? 'true' : undefined}
      >
        <button
          type="button"
          onClick={() => setStickyOpen((v) => !v)}
          aria-expanded={stickyOpen}
          {...mineBubbleAttrs(stickyRelayed)}
          className={`w-full cursor-pointer truncate text-left text-md shadow-(--shadow-sticky) ${mineBubbleLook(stickyRelayed)}`}
        >
          {said}
        </button>
        {stickyOpen && (
          <button
            type="button"
            onClick={() => setStickyOpen(false)}
            data-testid="sticky-user-expanded"
            {...mineBubbleAttrs(stickyRelayed)}
            className={`absolute inset-x-0 top-0 z-10 max-h-60 cursor-pointer overflow-y-auto whitespace-pre-wrap break-words text-left text-md shadow-(--shadow-sticky) ${mineBubbleLook(stickyRelayed)}`}
          >
            {said}
          </button>
        )}
      </div>
    </div>
  )
}
