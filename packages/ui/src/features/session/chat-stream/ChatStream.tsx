import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ComponentProps, ReactNode, RefObject } from 'react'
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual'
import { useShallow } from 'zustand/react/shallow'
import type { SessionSummary } from '@cc/core'
import { foldFacts, mailUnread } from '../../../store/mailPeeks.js'
import { GAP_ROW, missingAt, withGapRow } from '../../../store/historyGap.js'
import { inFlightKey, inlineFrameShown, mailIdsIn, useStore, type ChatItem } from '../../../store/store.js'
import { currentStop, useWorkingSince } from '../../../store/selectors.js'
import { ChatSkeleton } from '../../../components/Skeleton.jsx'
import { bubbleLook } from '../../../components/bubble.js'
import { OverlayScrollbar } from '../../../components/OverlayScrollbar.jsx'
import { useAnswerGuard } from '../../approval/answerGuard.js'
import { RequestCards } from '../../approval/RequestCards.jsx'
import { ChatRow, SaidAt } from '../chat-rows/ChatRow.jsx'
import { FoldLine } from './FoldLine.jsx'
import { TurnLine, type Turn } from './TurnState.jsx'
import { dayBreaksOnPage, drawnRows, foldIsOpen, foldRuns, liveRun, rowsBeyond, runningCall, type Fold } from './foldRuns.js'
import { AroundCommit } from './AroundCommit.jsx'
import { LoadLine } from './LoadLine.jsx'
import { OlderSentinel } from './OlderSentinel.jsx'
import { StickyUser, useStickyUser } from './StickyUser.jsx'
import { useChatScroll } from './useChatScroll.js'
import { useMissingRows } from './useMissingRows.js'
import { useChatRows, useStreamedRow } from '../chatRows.js'
import { useReadGiveUp } from '../useReadGiveUp.js'
import { DOCK_FADE, DOCK_ROOM } from '../MessageDock.jsx'
import { EDGE_FADE_PX, useEdgeFade } from '../../../components/useEdgeFade.js'
import { answerEnds as answerEndsOf, bubbleOf, dayBreaks as dayBreaksOf, joinsNext, reportLinks, type BubblePart } from './answerBubble.js'
import { withoutSentCalls } from './sentCalls.js'
import { ReplyReports } from '../../reports/ReplyReports.jsx'
import { forgetUnlistedSizes, rowKeys, trackEnd, writeScroll } from '../scroll.js'

export function SessionChat(props: Omit<ComponentProps<typeof ChatStream>, 'chat'>) {
  return <ChatStream {...props} chat={useChatRows(props.sessionId)} />
}

function ChatStream({
  scrollRef,
  chat: loaded,
  pending,
  questions,
  proposals,
  sessionId,
  projectRoot,
  working,
  folded = false,
  dockUp = true,
  yieldSpace = false,
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  chat: ChatItem[]
  pending: SessionSummary['pendingApproval']
  questions: SessionSummary['pendingQuestions']
  proposals: number
  sessionId: string
  projectRoot: string | null
  working: boolean
  folded?: boolean
  dockUp?: boolean
  yieldSpace?: boolean
}) {
  const gap = useStore(useShallow((s) => missingAt(s, sessionId, 'gap')))
  const whole = useMemo(() => withGapRow(loaded, gap), [loaded, gap])
  const peeks = useStore((s) => s.mailPeeks)
  const unread = useMemo(() => new Set(whole.filter((item) => mailUnread(item, peeks))), [whole, peeks])
  const wasUnread = useRef(unread)
  useEffect(() => void (wasUnread.current = unread), [unread])
  const chat = useMemo(() => withoutSentCalls(unread.size === 0 ? whole : whole.filter((item) => !unread.has(item))), [whole, unread])
  const projectId = useStore((s) => s.sessions[sessionId]?.projectId ?? null)
  const reading = useStore(
    (s) => chat.length === 0 && !s.history[sessionId] && (s.sessions[sessionId]?.lastSeq ?? 0) > 0,
  )
  const gaveUp = useReadGiveUp(reading, sessionId)
  const peekMail = useStore((s) => s.peekMail)
  useEffect(() => void peekMail(mailIdsIn(whole)), [whole, peekMail])
  const [end] = useState(trackEnd)
  const atEnd = useCallback(() => end.place() === 'end', [end])
  const searchTarget = useStore((s) => s.searchTargets[sessionId] ?? null)

  const inlineFramesVersion = useStore((s) => s.inlineFramesVersion)
  const views = useStore((s) => s.inlineViews[sessionId])
  const opened = useStore((s) => s.foldOpen[sessionId])
  const hit = useMemo(() => (searchTarget ? chat.findIndex((c) => c.storedSeq === searchTarget.seq) : -1), [chat, searchTarget])
  const inbox = useStore((s) => s.mail)
  const facts = useMemo(() => foldFacts(views, peeks, inbox), [views, peeks, inbox])
  const { runs, runOf } = useMemo(() => foldRuns(chat, facts), [chat, facts])
  const [motion, setMotion] = useState<{ sessionId: string; first: number; kind: 'in' | 'out' } | null>(null)
  const motionTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(motionTimer.current), [])
  const mine = motion?.sessionId === sessionId ? motion : null
  const folds = useMemo(() => {
    const heads = new Map<number, { fold: Fold; open: boolean; closing: boolean }>()
    const hidden = new Uint8Array(chat.length)
    for (const fold of runs) {
      const closing = mine?.kind === 'out' && mine.first === fold.first
      const open = foldIsOpen(fold, opened, hit < 0 ? null : hit) || closing
      heads.set(fold.first, { fold, open, closing })
      if (!open) hidden.fill(1, fold.first + 1, fold.last + 1)
    }
    return { heads, hidden }
  }, [runs, opened, hit, chat.length, mine])
  useEffect(() => {
    const head = hit < 0 ? -1 : (runOf[hit] ?? -1)
    const run = head < 0 ? undefined : folds.heads.get(head)?.fold
    if (run && !run.keys.some((k) => opened?.[k])) useStore.getState().setFoldOpen(sessionId, run.keys, true)
  }, [hit, runOf, folds, opened, sessionId])
  const toggleFold = (fold: Fold, open: boolean) => {
    clearTimeout(motionTimer.current)
    const fade = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const settle = () => {
      if (fade) motionTimer.current = setTimeout(() => setMotion(null), FOLD_FADE_MS + 50)
    }
    const closing = mine?.kind === 'out' && mine.first === fold.first
    if (!open || closing) {
      letGo()
      useStore.getState().setFoldOpen(sessionId, fold.keys, true)
      setMotion(fade && !closing ? { sessionId, first: fold.first, kind: 'in' } : null)
      return settle()
    }
    followOnceFolded()
    if (searchTarget && hit >= fold.first && hit <= fold.last) useStore.getState().clearSearchTarget(sessionId, searchTarget.at)
    useStore.getState().setFoldOpen(sessionId, fold.keys, false)
    setMotion(fade ? { sessionId, first: fold.first, kind: 'out' } : null)
    settle()
  }
  const keys = useMemo(() => rowKeys(chat).map((k, i) => (folds.hidden[i] ? `${k}~fold` : k)), [chat, folds])
  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (inlineFramesVersion === 0) return drawnRows(base, folds.hidden)
      const first = base[0] ?? 0
      const last = base[base.length - 1] ?? -1
      const held: number[] = []
      chat.forEach((item, i) => {
        if (
          (i < first || i > last) &&
          item.kind === 'tool' &&
          item.callId &&
          inlineFrameShown(sessionId, item.callId)
        )
          held.push(i)
      })
      return drawnRows(held.length ? [...base, ...held].sort((a, b) => a - b) : base, folds.hidden)
    },
    [chat, folds, sessionId, inlineFramesVersion],
  )
  const virtualizer = useVirtualizer({
    count: chat.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (folds.hidden[i] ? 0 : 64),
    overscan: CHAT_OVERSCAN,
    rangeExtractor,
    useAnimationFrameWithResizeObserver: true,
    getItemKey: (i) => keys[i] ?? `row@${i}`,
    scrollToFn: (offset, options, instance) => {
      if (instance.scrollElement) writeScroll(instance.scrollElement, offset, options, atEnd())
    },
  })
  forgetUnlistedSizes(virtualizer.itemSizeCache, keys)

  const sticky = useStickyUser({ sessionId, scrollRef, chat, virtualizer, folded })
  const { stickyIndex } = sticky
  const { onScroll, endLanding, noteScroll, leave, press, settling, letGo, followOnceFolded } = useChatScroll({
    sessionId,
    scrollRef,
    chat,
    virtualizer,
    end,
    searchTarget,
    syncSticky: sticky.syncSticky,
    scheduleStickyOverlap: sticky.scheduleStickyOverlap,
    pending,
    proposals,
    working,
  })

  const missing = useMissingRows({ sessionId, scrollRef, chat, virtualizer, atEnd })

  const waits = useAnswerGuard(sessionId, pending && inFlightKey(sessionId, pending.requestId))
  const wasSettling = useRef(false)
  const fadeIn = useCallback(() => {
    const el = scrollRef.current
    if (el && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' })
    }
  }, [scrollRef])
  useLayoutEffect(() => {
    if (wasSettling.current && !settling) fadeIn()
    wasSettling.current = settling
  }, [settling, fadeIn])
  const empty = chat.length === 0
  useLayoutEffect(() => {
    const f = requestAnimationFrame(() => {
      if (!wasSettling.current) fadeIn()
    })
    return () => cancelAnimationFrame(f)
  }, [sessionId, empty, fadeIn])

  const fade = useEdgeFade(scrollRef, [virtualizer.getTotalSize(), folded, yieldSpace, pending, questions.length, proposals, working], atEnd)

  const live = useMemo(() => liveRun(chat, runs, working), [chat, runs, working])
  const unconfirmed = useStore((s) => currentStop(s, sessionId)?.failed !== undefined)
  const stated = live && !unconfirmed && !folds.heads.get(live.first)?.open ? live : null
  const call = useStore((s) => (working ? runningCall(chat, s.externalApps, s.sessions[sessionId]?.backgroundTasks ?? []) : null))
  const turn: Turn = { sessionId, call }
  const dayBreaks = useMemo(
    () => dayBreaksOnPage(dayBreaksOf(chat), runs, chat.length, (f) => !!folds.heads.get(f.first)?.open),
    [chat, runs, folds],
  )
  const answerEnds = useMemo(() => answerEndsOf(whole, chat), [whole, chat])
  const workingSince = useWorkingSince(sessionId)
  const links = useMemo(() => reportLinks(whole, workingSince, chat), [whole, chat, workingSince])

  return (
    <div
      className={`relative flex min-h-0 flex-col ${yieldSpace ? 'h-0 flex-none overflow-hidden' : 'flex-1'}`}
    >
      <div
        ref={scrollRef}
        onScroll={onScroll}
        onWheel={(e) => {
          if (e.deltaY < 0) leave()
          else if (e.deltaY > 0) noteScroll()
          else endLanding()
        }}
        onPointerDown={(e) => press(e.target instanceof Element ? e.target : e.currentTarget)}
        onTouchMove={leave}
        onKeyDown={endLanding}
        className={`cc-scroll-overlay min-h-0 flex-1 overflow-y-auto px-conversation pt-4 focus-visible:-outline-offset-1 text-md leading-body ${DOCK_ROOM} ${
          settling ? 'invisible' : ''
        }`}
        role="region"
        aria-label="Conversation"
        data-testid="chat-stream"
        data-settling={settling || undefined}
      >
        <div>
          <StickyUser sticky={sticky} />

          <OlderSentinel sessionId={sessionId} scrollRef={scrollRef} load={missing.load} />
          {gaveUp && <LoadLine sessionId={sessionId} place="newest" />}

          <div
            ref={missing.listRef}
            className="w-full [overflow-anchor:none]"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
            data-sized-rows={virtualizer.itemSizeCache.size}
          >
            <div className="relative">
              {virtualizer.getVirtualItems().map((v) => {
                const item = chat[v.index]
                if (!item) return null
                const head = folds.heads.get(v.index)
                const inMotion = mine !== null && v.index > mine.first && v.index <= (folds.heads.get(mine.first)?.fold.last ?? -1)
                const hit = searchTarget !== null && item.storedSeq === searchTarget.seq
                return (
                <div
                  key={v.key}
                  ref={virtualizer.measureElement}
                  data-index={v.index}
                  className={`absolute left-0 w-full min-w-0 has-[[data-mail]]:pb-6 ${
                    item.kind === 'user'
                      ? 'pb-6 pt-3'
                      : joinsNext(bubbleOf(chat, v.index))
                        ? ''
                        : folds.heads.has(v.index + 1) || (head && !head.open)
                          ? 'pb-1'
                          : 'pb-3'
                  } ${v.index === stickyIndex && sticky.stickyCovers ? 'invisible' : ''} ${
                    inMotion ? (mine.kind === 'in' ? 'cc-fade' : 'cc-fade-out') : ''
                  } ${
                    hit ? 'rounded-md bg-surface-hover/70 ring-1 ring-ink-muted' : ''
                  }`}
                  data-search-hit={hit ? 'true' : undefined}
                  style={{ top: v.start }}
                >
                  {dayBreaks.has(v.index) && <DayDivider label={dayBreaks.get(v.index)!} />}
                  {head && (
                    <FoldLine
                      fold={head.fold}
                      open={head.open && !head.closing}
                      live={head.fold === live}
                      plannedIn={head.fold === live ? sessionId : null}
                      turn={head.fold === stated ? turn : null}
                      onToggle={() => toggleFold(head.fold, head.open)}
                    />
                  )}
                  {item === GAP_ROW && <OlderSentinel sessionId={sessionId} scrollRef={scrollRef} load={missing.load} inGap />}
                  {item !== GAP_ROW && (!head || head.open) && (
                    <StreamedRow
                      part={bubbleOf(chat, v.index)}
                      ends={answerEnds.has(v.index)}
                      after={links.has(v.index) ? <ReplyReports sessionId={sessionId} written={links.get(v.index) ?? []} /> : undefined}
                      item={item}
                      place={loaded.lastIndexOf(item)}
                      projectRoot={projectRoot}
                      projectId={projectId}
                      sessionId={sessionId}
                      leaving={isLeaving(virtualizer.range, v.index, folds.hidden)}
                      hit={hit}
                      arriving={wasUnread.current.has(item)}
                    />
                  )}
                </div>
                )
              })}
            </div>
          </div>
          <AroundCommit before={missing.beforeCommit} after={missing.afterCommit} />

          <RequestCards sessionId={sessionId} approval={pending} questions={questions} proposals={proposals > 0} waits={waits} />

          {working && !stated && <TurnLine {...turn} planned={!live} />}
        </div>
      </div>
      <div ref={fade.top} className="cc-edge-fade-top" style={{ height: EDGE_FADE_PX }} aria-hidden data-testid="chat-fade-top" />
      <div
        ref={fade.bottom}
        className="cc-edge-fade-bottom transition-[height] duration-300 ease-out motion-reduce:transition-none"
        style={{ height: dockUp ? DOCK_FADE : EDGE_FADE_PX }}
        aria-hidden data-testid="chat-fade-bottom"
      />
      {((reading && !gaveUp) || settling) && (
        <div
          className="pointer-events-none absolute inset-0 z-[6] overflow-hidden px-conversation pt-4"
          data-testid="chat-skeleton-cover"
        >
          <ChatSkeleton late />
        </div>
      )}
      <OverlayScrollbar
        scrollRef={scrollRef}
        onDrag={leave}
        testId="chat-scrollbar"
      />
    </div>
  )
}

function StreamedRow({ part, ends, after, place, ...row }: { part: BubblePart | null; ends: boolean; after?: ReactNode; place: number } & ComponentProps<typeof ChatRow>) {
  const item = useStreamedRow(row.sessionId, row.item, place)
  return (
    <AnswerBubble part={part} at={ends ? item.at : undefined} after={after}>
      <ChatRow {...row} item={item} />
    </AnswerBubble>
  )
}

const BUBBLE_EDGE: Record<BubblePart, string> = {
  solo: 'rounded-bubble border pt-3 pb-3',
  first: 'rounded-t-bubble border border-b-0 pt-3 pb-3',
  mid: 'border-x pb-3',
  last: 'rounded-b-bubble border border-t-0 pb-3',
}

export function AnswerBubble({ part, at, after, children }: { part: BubblePart | null; at?: number; after?: ReactNode; children: ReactNode }) {
  if (!part) return <>{children}</>
  const ends = part === 'last' || part === 'solo'
  return (
    <>
      <div className={`flow-root min-w-0 px-4 ${bubbleLook('theirs')} ${BUBBLE_EDGE[part]}`} data-bubble={part}>
        {children}
      </div>
      {ends && after}
      {ends && at !== undefined && <SaidAt at={at} className="pl-2" />}
    </>
  )
}

function DayDivider({ label }: { label: string }) {
  return (
    <div
      className="flex items-center gap-3 pb-4 pt-2 text-2xs text-ink-faint"
      data-testid="day-divider"
      role="separator"
    >
      <span className="h-px flex-1 bg-line" />
      <span className="shrink-0">{label}</span>
      <span className="h-px flex-1 bg-line" />
    </div>
  )
}

const FOLD_FADE_MS = 150

const CHAT_OVERSCAN = 12

function isLeaving(range: { startIndex: number; endIndex: number } | null, index: number, hidden: Uint8Array): boolean {
  return range !== null && rowsBeyond(range, index, hidden, CHAT_OVERSCAN) > CHAT_OVERSCAN
}
