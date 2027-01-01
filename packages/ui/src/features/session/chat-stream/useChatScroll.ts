import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { isTextEntry } from '../../../app/keys.js'
import type { Virtualizer } from '@tanstack/react-virtual'
import type { SessionSummary } from '@cc/core'
import { useStore, type ChatItem } from '../../../store/store.js'
import type { StickyUserState } from './StickyUser.jsx'
import {
  anchorAt,
  isAtBottom,
  isAtEnd,
  isScrollUpKey,
  laidOutAsMeasured,
  MOVED_UP_SLACK,
  type End,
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
  end,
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
  end: End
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

  const pressed = useRef<{ on: Element; place: number; behind: boolean } | null>(null)
  const writtenSinceFold = useRef<number | null>(null)
  const closingIn = useRef<ChatItem[] | null>(null)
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
    writtenSinceFold.current = null
    setAnchoring(true)
  }, [setAnchoring])
  const anchor = useRef<{ seq: number; offset: number } | null>(null)
  const lastHeight = useRef(0)

  const tellStore = useCallback(() => setStickToBottom(sessionId, end.place() !== 'away'), [sessionId, end, setStickToBottom])

  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    if (pressed.current && el.scrollTop < lastTop.current - MOVED_UP_SLACK && !isAtEnd(el)) leave()
    end.scrolled(el, lastTop.current, stillLanding.current)
    const place = end.place()
    lastHeight.current = el.scrollHeight
    if (!stillLanding.current) tellStore()
    lastTop.current = place !== 'end' || isAtEnd(el) ? el.scrollTop : Math.max(lastTop.current, el.scrollTop)
    if (!stillLanding.current) anchor.current = anchorAt(el.scrollTop, virtualizer.measurementsCache, chat)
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
    if (el && stillLanding.current) end.settle(el, isAtEnd(el) || end.place() === 'end')
    stillLanding.current = false
    tellStore()
    setSettling(false)
  }, [scrollRef, end, tellStore, setSettling])
  const noteScroll = useCallback(() => {
    endLanding()
    noteInput()
    if (searchTarget && end.place() !== 'end') clearSearchTarget(sessionId, searchTarget.at)
  }, [endLanding, noteInput, end, clearSearchTarget, sessionId, searchTarget])
  const leave = useCallback(() => {
    endLanding()
    if (scrollRef.current) end.leave(scrollRef.current, lastTop.current)
    noteScroll()
  }, [endLanding, noteScroll, scrollRef, end])
  useEffect(() => {
    const release = () => {
      if (!pressed.current) return
      const { behind } = pressed.current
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
      if (el.contains(t) || t === document.body || t === document.documentElement) leave()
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
  }, [scrollRef, noteInput, leave])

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
    end.settle(scrollRef.current, false)
    tellStore()
  }
  const follow = (el: HTMLElement): boolean => end.place() === 'end' && toEndUnlessPressed(el)
  const followRef = useRef(follow)
  followRef.current = follow

  useLayoutEffect(() => {
    const el = scrollRef.current
    end.settle(el, useStore.getState().stickToBottom[sessionId] !== false)
    lastTop.current = el?.scrollTop ?? 0
    lastHeight.current = el?.scrollHeight ?? 0
    landed.current = false
    landedSearchAt.current = null
    anchor.current = useStore.getState().scrollAnchor[sessionId] ?? null
    writtenSinceFold.current = null
    pressed.current = null
    setAnchoring(true)
    return () => {
      cancelAnimationFrame(landing.current)
      if (el && !stillLanding.current) {
        const kept = end.place() === 'away' ? anchor.current : null
        setScrollAnchor(sessionId, kept)
        setStickToBottom(sessionId, kept === null)
      }
      stillLanding.current = false
    }
  }, [sessionId, scrollRef, setStickToBottom, setScrollAnchor, end, setAnchoring])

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
      end.settle(scrollRef.current, false)
      landOnRow(
        () => chatRef.current.findIndex((c) => c.storedSeq === searchTarget.seq),
        (row, el) => Math.max(0, row.start - Math.max(0, (heightInView(el) - row.size) / 2)),
      )
      return
    }
    landed.current = true

    if (end.place() !== 'end') {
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
  }, [sessionId, chat, searchTarget, end, scrollRef, toEnd, land, landOnRow, setSettling])

  useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const resized = new ResizeObserver(() => {
      if (!stillLanding.current) followRef.current(el)
    })
    resized.observe(el)
    return () => resized.disconnect()
  }, [scrollRef])

  const totalSize = virtualizer.getTotalSize()
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !stillLanding.current || end.place() !== 'end' || el.scrollTop < lastTop.current - MOVED_UP_SLACK) return
    toEnd(el)
  }, [totalSize, scrollRef, end, toEnd])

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
    if (cut > 0) {
      end.shrunk(el)
      tellStore()
    }
    lastHeight.current = el.scrollHeight
    if (writtenSinceFold.current !== null) {
      if (cut > 0) closingIn.current = null
      const written = writtenSinceFold.current + (closingIn.current === useStore.getState().chat[sessionId] ? 0 : Math.max(0, -cut))
      writtenSinceFold.current = written
      const near = isAtBottom({ scrollTop: el.scrollTop, scrollHeight: el.scrollHeight - written, clientHeight: el.clientHeight })
      end.settle(el, near)
      tellStore()
      lastTop.current = el.scrollTop
      if (written === 0 || !near) return
      writtenSinceFold.current = null
    }
    if (!followRef.current(el)) return

    setAnchoring(true)
    const id = requestAnimationFrame(() => {
      if (scrollRef.current) followRef.current(scrollRef.current)
    })
    return () => cancelAnimationFrame(id)
  }, [totalSize, pending, proposals, working, scrollRef, end, sessionId, tellStore, setAnchoring])

  return { onScroll, endLanding, noteScroll, leave, press, settling, letGo, followOnceFolded }
}
