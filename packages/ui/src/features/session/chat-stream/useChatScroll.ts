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
  isAtEnd,
  isScrollUpKey,
  laidOutAsMeasured,
  MOVED_UP_SLACK,
  personIsScrolling,
  shouldFollowAgain,
  stickAfterScroll,
  type LaidOutRow,
} from '../scroll.js'

const LANDING_FRAMES = 30

const heightInView = (el: HTMLElement): number => el.clientHeight - (parseFloat(getComputedStyle(el).paddingBottom) || 0)

const placeInRows = (on: Element, scroller: HTMLElement): number => on.getBoundingClientRect().top + scroller.scrollTop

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
  proposals,
  working,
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
  proposals: number
  working: boolean
}) {
  const setStickToBottom = useStore((s) => s.setStickToBottom)
  const setScrollAnchor = useStore((s) => s.setScrollAnchor)
  const clearSearchTarget = useStore((s) => s.clearSearchTarget)

  const lastTop = useRef(0)

  const lastInputAt = useRef(-Infinity)
  const held = useRef(false)
  const pressed = useRef<{ on: Element; place: number; behind: boolean } | null>(null)
  const writtenSinceFold = useRef<number | null>(null)
  const closingIn = useRef<ChatItem[] | null>(null)
  const letGoAt = useRef<number | null>(null)
  const toEnd = useCallback((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight
    return (lastTop.current = el.scrollTop)
  }, [])
  const toEndUnlessPressed = useCallback(
    (el: HTMLElement): boolean => {
      const press = pressed.current
      if (!press) {
        toEnd(el)
        return true
      }
      press.behind = true
      if (!press.on.isConnected) return false
      const place = placeInRows(press.on, el)
      el.scrollTop += place - press.place
      lastTop.current = el.scrollTop
      press.place = place
      return false
    },
    [toEnd],
  )
  const setAnchoring = useCallback(
    (on: boolean) => scrollRef.current?.style.setProperty('overflow-anchor', on && !pressed.current ? '' : 'none'),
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
      const behind = pressed.current?.behind
      held.current = false
      pressed.current = null
      noteInput()
      if (behind) requestAnimationFrame(() => scrollRef.current && followRef.current(scrollRef.current))
    }
    const onMove = (e: PointerEvent) => {
      if (e.buttons === 0) release()
    }
    const onKey = (e: KeyboardEvent) => {
      const el = scrollRef.current
      const t = e.target
      if (!el || !isScrollUpKey(e) || !(t instanceof Node)) return
      if (isTextEntry(t)) return
      if (el.contains(t) || t === document.body || t === document.documentElement) noteInput()
    }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('contextmenu', release, true)
    window.addEventListener('pointercancel', release)
    window.addEventListener('touchend', release)
    window.addEventListener('touchcancel', release)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('contextmenu', release, true)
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
    stickToBottom.current = next.sticking && (stickToBottom.current || !stillLanding.current)
    wasAtBottom.current = stickToBottom.current
    lastHeight.current = el.scrollHeight
    if (!stillLanding.current) setStickToBottom(sessionId, next.sticking)
    lastTop.current = next.lastTop
    if (!stillLanding.current) anchor.current = anchorAt(el.scrollTop, virtualizer.measurementsCache, chat)
    if (
      searchTarget &&
      (landed.current || !next.sticking) &&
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
  const endLanding = useCallback(() => {
    const el = scrollRef.current
    cancelAnimationFrame(landing.current)
    if (el && stillLanding.current) wasAtBottom.current = stickToBottom.current ||= isAtBottom(el)
    stillLanding.current = false
    setStickToBottom(sessionId, stickToBottom.current)
    setSettling(false)
  }, [sessionId, scrollRef, stickToBottom, setStickToBottom, setSettling])
  const land = useCallback(
    (step: (el: HTMLElement) => boolean) => {
      let frames = 0
      cancelAnimationFrame(landing.current)
      stillLanding.current = true
      setSettling(true)
      const frame = () => {
        const el = scrollRef.current
        if (!el) return
        if (step(el) && ++frames < LANDING_FRAMES) landing.current = requestAnimationFrame(frame)
        else endLanding()
      }
      landing.current = requestAnimationFrame(frame)
    },
    [scrollRef, setSettling, endLanding],
  )
  const landOnRow = useCallback(
    (rowOf: () => number, topOf: (row: { start: number; size: number }, el: HTMLElement) => number) => {
      let prev = -1
      land((el) => {
        const index = rowOf()
        const row = virtRef.current.measurementsCache[index]
        if (index < 0 || !row) return index >= 0
        const target = topOf(row, el)
        el.scrollTop = target
        lastTop.current = el.scrollTop
        if (Math.abs(target - prev) <= 1 && laidOutAsMeasured(mountedRows(el), index, row.start)) setSettling(false)
        prev = target
        return true
      })
    },
    [land, setSettling],
  )

  const press = (on: Element) => {
    const el = scrollRef.current
    if (!el) return
    endLanding()
    held.current = true
    pressed.current = { on, place: placeInRows(on, el), behind: false }
    noteInput()
  }
  const followOnceFolded = () => {
    writtenSinceFold.current = 0
    closingIn.current = useStore.getState().chat[sessionId] ?? null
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
      touched: !isAtEnd(el) && personIsScrolling({ now: performance.now(), lastInputAt: lastInputAt.current, held: held.current }),
    })
    if (decision === 'release') letGo()
    return decision === 'follow' && toEndUnlessPressed(el)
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
    pressed.current = null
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

  useLayoutEffect(() => {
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
      landOnRow(
        () => chatRef.current.findIndex((c) => c.storedSeq === searchTarget.seq),
        (row, el) => Math.max(0, row.start - Math.max(0, (heightInView(el) - row.size) / 2)),
      )
      return
    }
    landed.current = true

    if (!stickToBottom.current) {
      const anchor = useStore.getState().scrollAnchor[sessionId]
      if (!anchor) return
      landOnRow(() => chatRef.current.findIndex((c) => c.seq === anchor.seq), (row) => row.start + anchor.offset)
      return
    }

    let mine = -1
    land((el) => {
      if (mine >= 0 && el.scrollTop < mine - MOVED_UP_SLACK) return false
      mine = toEnd(el)
      if (isAtBottom(el)) setSettling(false)
      return true
    })
  }, [sessionId, chat, searchTarget, stickToBottom, toEnd, land, landOnRow, setSettling])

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

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return

    if (stillLanding.current) {
      if (isAtEnd(el)) lastTop.current = el.scrollTop
      lastHeight.current = el.scrollHeight
      return
    }

    const cut = lastHeight.current - el.scrollHeight
    if (cut > 0) lastTop.current = Math.max(0, lastTop.current - cut)
    lastHeight.current = el.scrollHeight
    if (writtenSinceFold.current !== null) {
      if (cut > 0) closingIn.current = null
      const written = writtenSinceFold.current + (closingIn.current === useStore.getState().chat[sessionId] ? 0 : Math.max(0, -cut))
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
      if (later && shouldFollowAgain(later)) toEndUnlessPressed(later)
    })
    return () => cancelAnimationFrame(id)
  }, [totalSize, pending, proposals, working, scrollRef, stickToBottom, sessionId, setStickToBottom, setAnchoring, toEndUnlessPressed])

  return { onScroll, endLanding, noteInput, press, held, settling, letGo, followOnceFolded }
}
