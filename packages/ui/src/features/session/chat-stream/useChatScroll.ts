import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { isTextEntry } from '../../../app/keys.js'
import type { Virtualizer } from '@tanstack/react-virtual'
import type { SessionSummary } from '@cc/core'
import { useStore, type ChatItem } from '../../../store/store.js'
import type { StickyUserState } from './StickyUser.jsx'
import {
  anchorAt,
  decideFollow,
  isAtBottom,
  isScrollUpKey,
  laidOutAsMeasured,
  MOVED_UP_SLACK,
  personIsScrolling,
  shouldFollowAgain,
  stickAfterScroll,
  type LaidOutRow,
} from '../scroll.js'

const LANDING_FRAMES = 30

function mountedRows(scroller: HTMLElement): LaidOutRow[] {
  return [...scroller.querySelectorAll<HTMLElement>('[data-index]')].map((row) => ({
    index: Number(row.dataset.index),
    top: row.offsetTop,
    height: row.getBoundingClientRect().height,
  }))
}

export function useChatScroll({
  sessionId,
  scrollRef,
  chat,
  virtualizer,
  stickToBottom,
  searchTarget,
  syncSticky,
  scheduleStickyOverlap,
  pending,
  working,
  bottomPad,
}: {
  sessionId: string
  scrollRef: RefObject<HTMLDivElement | null>
  chat: ChatItem[]
  virtualizer: Virtualizer<HTMLDivElement, Element>
  stickToBottom: RefObject<boolean>
  searchTarget: { seq: number; at: number } | null
  syncSticky: StickyUserState['syncSticky']
  scheduleStickyOverlap: StickyUserState['scheduleStickyOverlap']
  pending: SessionSummary['pendingApproval']
  working: boolean
  bottomPad: number | undefined
}) {
  const setStickToBottom = useStore((s) => s.setStickToBottom)
  const setScrollAnchor = useStore((s) => s.setScrollAnchor)
  const clearSearchTarget = useStore((s) => s.clearSearchTarget)

  const lastTop = useRef(0)

  const lastInputAt = useRef(-Infinity)
  const held = useRef(false)
  const writtenSinceFold = useRef<number | null>(null)
  const letGoAt = useRef<number | null>(null)
  const toEnd = useCallback((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight
    return (lastTop.current = el.scrollTop)
  }, [])
  const setAnchoring = useCallback(
    (on: boolean) => scrollRef.current?.style.setProperty('overflow-anchor', on ? '' : 'none'),
    [scrollRef],
  )
  const noteInput = useCallback(() => {
    lastInputAt.current = performance.now()
    writtenSinceFold.current = null
    setAnchoring(true)
  }, [setAnchoring])
  useEffect(() => {
    const release = () => {
      if (!held.current) return
      held.current = false
      noteInput()
    }
    const onKey = (e: KeyboardEvent) => {
      const el = scrollRef.current
      const t = e.target
      if (!el || !isScrollUpKey(e) || !(t instanceof Node)) return
      if (isTextEntry(t)) return
      if (el.contains(t) || t === document.body || t === document.documentElement) noteInput()
    }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    window.addEventListener('touchend', release)
    window.addEventListener('touchcancel', release)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
      window.removeEventListener('touchend', release)
      window.removeEventListener('touchcancel', release)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [scrollRef, noteInput])

  const anchor = useRef<{ seq: number; offset: number } | null>(null)
  const wasAtBottom = useRef(true)
  const lastHeight = useRef(0)

  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    if (el.scrollTop !== letGoAt.current) letGoAt.current = null
    const next =
      letGoAt.current === null
        ? stickAfterScroll({ sticking: stickToBottom.current, lastTop: lastTop.current, pos: el })
        : { sticking: stickToBottom.current, lastTop: el.scrollTop }
    stickToBottom.current = next.sticking
    wasAtBottom.current = stickToBottom.current
    lastHeight.current = el.scrollHeight
    if (!stillLanding.current) setStickToBottom(sessionId, next.sticking)
    lastTop.current = next.lastTop
    if (!stillLanding.current) anchor.current = anchorAt(el.scrollTop, virtualizer.measurementsCache, chat)
    if (
      searchTarget &&
      !stillLanding.current &&
      personIsScrolling({ now: performance.now(), lastInputAt: lastInputAt.current, held: held.current })
    )
      clearSearchTarget(sessionId, searchTarget.at)
    syncSticky()
    scheduleStickyOverlap.current()
  }

  const landed = useRef(false)
  const landing = useRef(0)
  const stillLanding = useRef(false)
  const landedSearchAt = useRef<number | null>(null)

  const chatRef = useRef(chat)
  chatRef.current = chat
  const virtRef = useRef(virtualizer)
  virtRef.current = virtualizer

  const [settling, setSettlingState] = useState(false)
  const syncStickyRef = useRef(syncSticky)
  syncStickyRef.current = syncSticky
  const setSettling = useCallback((on: boolean) => {
    if (!on) syncStickyRef.current()
    setSettlingState(on)
  }, [])
  const endLanding = () => {
    cancelAnimationFrame(landing.current)
    stillLanding.current = false
    setSettling(false)
  }

  const followOnceFolded = () => {
    writtenSinceFold.current = 0
    setAnchoring(false)
  }
  const letGo = () => {
    endLanding()
    writtenSinceFold.current = null
    setAnchoring(false)
    lastTop.current = scrollRef.current?.scrollTop ?? 0
    letGoAt.current = lastTop.current
    stickToBottom.current = false
    setStickToBottom(sessionId, false)
  }
  const follow = (el: HTMLElement): boolean => {
    const decision = decideFollow({
      sticking: stickToBottom.current,
      scrollTop: el.scrollTop,
      lastTop: lastTop.current,
      touched: personIsScrolling({ now: performance.now(), lastInputAt: lastInputAt.current, held: held.current }),
    })
    if (decision === 'release') letGo()
    if (decision !== 'follow') return false
    toEnd(el)
    return true
  }
  const followRef = useRef(follow)
  followRef.current = follow

  useLayoutEffect(() => {
    const el = scrollRef.current
    stickToBottom.current = useStore.getState().stickToBottom[sessionId] ?? true
    wasAtBottom.current = stickToBottom.current
    lastTop.current = el?.scrollTop ?? 0
    lastHeight.current = el?.scrollHeight ?? 0
    landed.current = false
    landedSearchAt.current = null
    anchor.current = null
    writtenSinceFold.current = null
    letGoAt.current = null
    setAnchoring(true)
    return () => {
      cancelAnimationFrame(landing.current)
      if (el && !stillLanding.current) {
        setScrollAnchor(sessionId, wasAtBottom.current ? null : anchor.current)
      }
      if (el && !stillLanding.current) setStickToBottom(sessionId, wasAtBottom.current)
      stillLanding.current = false
    }
  }, [sessionId, scrollRef, setStickToBottom, setScrollAnchor, stickToBottom, setAnchoring])

  useEffect(() => {
    if (searchTarget && landedSearchAt.current !== searchTarget.at) {
      landed.current = false
      landedSearchAt.current = searchTarget.at
    }
    if (landed.current || chat.length === 0) return
    if (searchTarget) {
      const index = chat.findIndex((c) => c.storedSeq === searchTarget.seq)
      if (index < 0) return
      landed.current = true
      stickToBottom.current = false
      wasAtBottom.current = false
      let frames = 0
      let prev = -1
      stillLanding.current = true
      setSettling(true)
      const seek = () => {
        const el = scrollRef.current
        if (!el) return
        const targetIndex = chatRef.current.findIndex((c) => c.storedSeq === searchTarget.seq)
        const m = targetIndex < 0 ? undefined : virtRef.current.measurementsCache[targetIndex]
        if (!m) return
        const target = Math.max(0, m.start - Math.max(0, (el.clientHeight - m.size) / 2))
        el.scrollTop = target
        lastTop.current = el.scrollTop
        if (Math.abs(target - prev) <= 1 && laidOutAsMeasured(mountedRows(el), targetIndex, m.start)) setSettling(false)
        prev = target
        if (++frames < LANDING_FRAMES) landing.current = requestAnimationFrame(seek)
        else {
          stillLanding.current = false
          setSettling(false)
        }
      }
      landing.current = requestAnimationFrame(seek)
      return
    }
    landed.current = true

    if (!stickToBottom.current) {
      const anchor = useStore.getState().scrollAnchor[sessionId]
      if (!anchor) return
      let frames = 0
      let prev = -1
      stillLanding.current = true
      setSettling(true)
      const seek = () => {
        const el = scrollRef.current
        if (!el) return
        const index = chatRef.current.findIndex((c) => c.seq === anchor.seq)
        if (index < 0) {
          stillLanding.current = false
          setSettling(false)
          return
        }
        const m = virtRef.current.measurementsCache[index]
        if (m) {
          const target = m.start + anchor.offset
          el.scrollTop = target
          lastTop.current = el.scrollTop
          if (Math.abs(target - prev) <= 1 && laidOutAsMeasured(mountedRows(el), index, m.start)) setSettling(false)
          prev = target
        }
        if (++frames < LANDING_FRAMES) landing.current = requestAnimationFrame(seek)
        else {
          stillLanding.current = false
          setSettling(false)
        }
      }
      landing.current = requestAnimationFrame(seek)
      return
    }

    let frames = 0
    let mine = -1
    stillLanding.current = true
    setSettling(true)
    const step = () => {
      const el = scrollRef.current
      if (!el) return
      if (mine >= 0 && el.scrollTop < mine - MOVED_UP_SLACK) {
        stillLanding.current = false
        setSettling(false)
        return
      }
      mine = toEnd(el)
      if (isAtBottom(el)) setSettling(false)
      if (++frames < LANDING_FRAMES) landing.current = requestAnimationFrame(step)
      else {
        stillLanding.current = false
        setSettling(false)
      }
    }
    landing.current = requestAnimationFrame(step)
  }, [sessionId, chat, searchTarget, scrollRef, stickToBottom, toEnd])

  useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const resized = new ResizeObserver(() => {
      if (!stillLanding.current) followRef.current(el)
    })
    resized.observe(el)
    return () => resized.disconnect()
  }, [scrollRef, stickToBottom])

  const totalSize = virtualizer.getTotalSize()
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !stillLanding.current || !stickToBottom.current || el.scrollTop < lastTop.current - MOVED_UP_SLACK) return
    toEnd(el)
  }, [totalSize, scrollRef, stickToBottom, toEnd])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return

    if (stillLanding.current) {
      lastTop.current = el.scrollTop
      lastHeight.current = el.scrollHeight
      return
    }

    const cut = lastHeight.current - el.scrollHeight
    if (cut > 0) lastTop.current = Math.max(0, lastTop.current - cut)
    lastHeight.current = el.scrollHeight
    if (writtenSinceFold.current !== null) {
      const written = writtenSinceFold.current + Math.max(0, -cut)
      writtenSinceFold.current = written
      stickToBottom.current = isAtBottom({ scrollTop: el.scrollTop, scrollHeight: el.scrollHeight - written, clientHeight: el.clientHeight })
      setStickToBottom(sessionId, stickToBottom.current)
      lastTop.current = el.scrollTop
      if (written === 0 || !stickToBottom.current) return
      writtenSinceFold.current = null
    }
    if (!followRef.current(el)) return

    setAnchoring(true)
    const id = requestAnimationFrame(() => {
      const later = scrollRef.current
      if (!later || !shouldFollowAgain(later)) return
      toEnd(later)
    })
    return () => cancelAnimationFrame(id)
  }, [totalSize, pending, working, bottomPad, scrollRef, stickToBottom, sessionId, setStickToBottom, setAnchoring, toEnd])

  return { onScroll, endLanding, noteInput, held, settling, letGo, followOnceFolded }
}
