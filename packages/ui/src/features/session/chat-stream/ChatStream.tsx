import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual'
import type { SessionSummary } from '@cc/core'
import { inlineFrameShown, useStore, type ChatItem } from '../../../store/store.js'
import { ChatSkeleton } from '../../../components/Skeleton.jsx'
import { bubbleLook } from '../../../components/bubble.js'
import { OverlayScrollbar } from '../../../components/OverlayScrollbar.jsx'
import { ApprovalCard } from '../../approval/ApprovalCard.jsx'
import { QuestionCard } from '../../approval/QuestionCard.jsx'
import { MailAskCard } from '../MailAskCard.jsx'
import { ChatRow, SaidAt } from '../chat-rows/ChatRow.jsx'
import { ActivityRow } from './ActivityRow.jsx'
import { FoldLine } from './FoldLine.jsx'
import { dayBreaksOnPage, foldIsOpen, foldRuns, liveRun, liveStep, rowsBeyond, type Fold } from './foldRuns.js'
import { OlderSentinel } from './OlderSentinel.jsx'
import { StickyUser, useStickyUser } from './StickyUser.jsx'
import { useChatScroll } from './useChatScroll.js'
import { EDGE_FADE_PX, useEdgeFade } from './useEdgeFade.js'
import { answerEnds as answerEndsOf, bubbleOf, dayBreaks as dayBreaksOf, joinsNext, type BubblePart } from './answerBubble.js'
import { forgetUnlistedSizes, rowKeys, writeScroll } from '../scroll.js'

/*
 * A session's conversation as a virtual list (#428): the rows, the pinned banner for the turn
 * being read, the cards still waiting on the person, and the activity row at the end.
 */

/** How long a conversation's skeleton waits for its history before the pane is left empty */
const SKELETON_GIVE_UP_MS = 10_000

/**
 * The conversation stream — virtual scrolling (D-1).
 *
 * Once a single session reaches hundreds of turns, rendering everything might hold up, but
 * scrolling breaks down. This renders only what is on screen, while keeping two guarantees:
 *   1. It sticks to the bottom automatically while streaming, but **never interrupts a person
 *      who has scrolled up to read**
 *   2. The approval card is always the last item — nothing pending should have to be found by
 *      scrolling
 */
export function ChatStream({
  scrollRef,
  chat,
  pending,
  questions,
  sessionId,
  projectRoot,
  working,
  activity,
  bottomPeek = false,
  bottomPad,
  yieldSpace = false,
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  chat: ChatItem[]
  pending: SessionSummary['pendingApproval']
  questions: SessionSummary['pendingQuestions']
  sessionId: string
  projectRoot: string | null
  working: boolean
  activity: SessionSummary['activity']
  /**
   * A raised composer covers the bottom — this reserves margin so the last line is
   * never permanently hidden under it. It also says the pane is folded: the pinned copy of the last user
   * message leaves the screen while it holds (StickyUser)
   */
  bottomPeek?: boolean
  /**
   * The conversation is empty and the new session's start screen takes the space (owner, 2026-10-18: centred in it):
   * the list stays mounted (its scroller and measurements are kept) but takes no height.
   */
  yieldSpace?: boolean
  /**
   * The height (px) of the raised input card. When set, the margin below grows by **exactly
   * that card's height**.
   *
   * It pushes the content up instead of overlaying it: an overlay keeps the row being read
   * still, but then the card rising covers **the last few lines**, and they cannot be read.
   * The value has to match the card's actual height, so it takes a measured number rather than a constant — the card grows when an attachment is added or the
   * input field wraps to more than one line.
   */
  bottomPad?: number
}) {
  // File links should open in this pane's project (#182) — not the focused session's
  const projectId = useStore((s) => s.sessions[sessionId]?.projectId ?? null)
  /*
   * A conversation that has messages but none read yet (switched to, or the app just opened) shows the shape of one
   * while its history arrives, instead of an empty pane. A read that keeps failing gives up after a while: the
   * empty pane is then the truth (nothing could be read), and a skeleton left forever would say otherwise.
   */
  const reading = useStore(
    (s) => chat.length === 0 && !s.history[sessionId] && (s.sessions[sessionId]?.lastSeq ?? 0) > 0,
  )
  const [gaveUp, setGaveUp] = useState(false)
  useEffect(() => {
    setGaveUp(false)
    if (!reading) return
    const t = setTimeout(() => setGaveUp(true), SKELETON_GIVE_UP_MS)
    return () => clearTimeout(t)
  }, [reading, sessionId])
  /*
   * "Was I at the bottom" is the session's fact, not this component's (issue #31).
   *
   * It stays a ref here because the follow logic reads it from a scroll handler and from
   * effects — re-rendering on it would mean re-rendering on every scroll — but the ref is
   * only a copy. The session holds the original, so a panel that is torn down and built
   * again does not get to decide for itself where the person was.
   */
  const stickToBottom = useRef(true)
  const searchTarget = useStore((s) => s.searchTargets[sessionId] ?? null)

  /*
   * A row rendering an in-conversation app view is never detached (M4 B-1). The virtual
   * scroller detaches rows that scroll far out of view from the DOM, and if that row has an app
   * view (an iframe), its window disappears the moment it is detached, so any teardown sent
   * after that never arrives. So a row like that is held onto (rangeExtractor, below) even once
   * it falls outside its natural range, and is given `leaving` — once the view sends teardown
   * and collapses into the placeholder, the handle is unregistered (inlineFramesVersion), and
   * only then does the row actually get detached.
   */
  const inlineFramesVersion = useStore((s) => s.inlineFramesVersion)
  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (inlineFramesVersion === 0) return base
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
      return held.length ? [...base, ...held].sort((a, b) => a - b) : base
    },
    [chat, sessionId, inlineFramesVersion],
  )
  /*
   * The runs of thinking and tool calls between the bubbles, folded into one line each (#2007, foldRuns.ts). The list
   * keeps one virtual row per chat row, so every index the scroller, the banner and a search hit speak in stays the
   * same: a folded run's first row draws the line and the rest stand at no height (their row is not drawn at all).
   * A run is shown open when the person pressed it (`foldOpen`, kept in the store so a detached row and a session
   * left come back as they were) or when a search hit is inside it.
   */
  const views = useStore((s) => s.inlineViews[sessionId])
  const opened = useStore((s) => s.foldOpen[sessionId])
  const hit = useMemo(() => (searchTarget ? chat.findIndex((c) => c.storedSeq === searchTarget.seq) : -1), [chat, searchTarget])
  const { runs, runOf } = useMemo(() => foldRuns(chat, (id) => !!views?.[id]), [chat, views])
  /*
   * A run opens with a fade of its rows (`cc-fade`) and closes with one (`cc-fade-out`): a short change of brightness,
   * no travel (none at all under reduced motion: `toggleFold` sets no fade then, though `cc-fade` itself is a 100ms fade there). The press never waits and is never at the fade's mercy:
   * the store takes it at once, and only the rows stay on the page a moment longer to fade (`closing`), so a panel
   * closed or a session left in that moment has still folded the run.
   */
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
  // A search hit inside a folded run opens it for good, as pressing it would (the open state is read the same way)
  useEffect(() => {
    const head = hit < 0 ? -1 : (runOf[hit] ?? -1)
    const run = head < 0 ? undefined : folds.heads.get(head)?.fold
    if (run && !run.keys.some((k) => opened?.[k])) useStore.getState().setFoldOpen(sessionId, run.keys, true)
  }, [hit, runOf, folds, opened, sessionId])
  const toggleFold = (fold: Fold, open: boolean) => {
    clearTimeout(motionTimer.current)
    // The person took the view off the end: opening or closing below it must not pull it back down to follow the end
    stickToBottom.current = false
    const fade = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const settle = () => {
      if (fade) motionTimer.current = setTimeout(() => setMotion(null), FOLD_FADE_MS + 50)
    }
    // Pressed again while its rows still fade out: the press opens it again, it never waits for the fade
    const closing = mine?.kind === 'out' && mine.first === fold.first
    if (!open || closing) {
      useStore.getState().setFoldOpen(sessionId, fold.keys, true)
      setMotion(fade && !closing ? { sessionId, first: fold.first, kind: 'in' } : null)
      return settle()
    }
    // A run held open by the search hit in it closes the hit with it, or it would open again
    if (searchTarget && hit >= fold.first && hit <= fold.last) useStore.getState().clearSearchTarget(sessionId, searchTarget.at)
    useStore.getState().setFoldOpen(sessionId, fold.keys, false)
    setMotion(fade ? { sessionId, first: fold.first, kind: 'out' } : null)
    settle()
  }
  /*
   * Never two rows under one key: a shared key leaves copies of a row behind in the DOM (#64, `rowKeys`). A row a fold
   * hides has a key of its own, so what was measured while it showed is not taken for its height at none, and it is
   * measured fresh when the run opens.
   */
  const keys = useMemo(() => rowKeys(chat).map((k, i) => (folds.hidden[i] ? `${k}~fold` : k)), [chat, folds])
  const virtualizer = useVirtualizer({
    count: chat.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (folds.hidden[i] ? 0 : 64),
    overscan: CHAT_OVERSCAN,
    rangeExtractor,
    /*
     * Defers height measurement to the next frame.
     *
     * With the default (false), the ResizeObserver callback calls flushSync immediately, and
     * React 19 dumps a warning when it encounters that mid-render (8 lines in the dev log
     * reading "flushSync was called from inside a lifecycle method"). Real errors must not be
     * allowed to get buried under that noise.
     */
    useAnimationFrameWithResizeObserver: true,
    getItemKey: (i) => keys[i] ?? `row@${i}`,
    /*
     * The scroller's size-change compensation is applied to where the view is now, not to the
     * offset the scroller last saw in a scroll event — which is a frame stale right after our
     * own landing or following write, and puts the view 54px above the end in WebKit. While the
     * view sticks to the end there is none at all (see `writeScroll`).
     */
    scrollToFn: (offset, options, instance) => {
      if (instance.scrollElement) writeScroll(instance.scrollElement, offset, options, stickToBottom.current)
    },
  })
  /*
   * The focus view's pane is one instance for every session it shows, and the scroller never
   * forgets a measured height, so its cache would keep one for every row ever shown (#392). Pruned
   * here, during render, so the heights the next layout reads are already the list's own.
   */
  forgetUnlistedSizes(virtualizer.itemSizeCache, keys)

  /*
   * The banner is asked first because the scroll handler moves it. Neither hook's effects read
   * what the other's write, so their order between the two does not matter (#428).
   */
  const sticky = useStickyUser({ scrollRef, chat, virtualizer, folded: bottomPeek })
  const { stickyIndex } = sticky
  const { onScroll, endLanding, noteInput, held, settling } = useChatScroll({
    sessionId,
    scrollRef,
    chat,
    virtualizer,
    stickToBottom,
    searchTarget,
    syncSticky: sticky.syncSticky,
    scheduleStickyOverlap: sticky.scheduleStickyOverlap,
    pending,
    working,
    bottomPad,
  })

  /*
   * The conversation fades in as it opens (owner, 2026-10-18), started by hand when the list stops hiding. A CSS
   * transition on the class is not enough: when the list settles within one frame (already at the bottom), the hidden
   * state is never painted, so there is nothing to transition from, and some opens (the Assistant's, often) just
   * appear.
   */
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
  /*
   * An open that never settles (nothing to land on, or a screen such as the Assistant's that shows a conversation
   * already in place) fades in too: one frame after it opens, unless a landing has started by then, whose end fades it.
   */
  useLayoutEffect(() => {
    const f = requestAnimationFrame(() => {
      if (!wasSettling.current) fadeIn()
    })
    return () => cancelAnimationFrame(f)
  }, [sessionId, fadeIn])

  // The edges where more conversation lies beyond them fade, so a line the edge cuts reads as scrolling (#1706)
  const fade = useEdgeFade(scrollRef, stickToBottom, [virtualizer.getTotalSize(), bottomPad, bottomPeek, yieldSpace, pending, questions.length, working])

  // Where a new day begins, and which bubble ends an answer and carries its time (answerBubble.ts)
  const live = useMemo(() => liveRun(chat, runs, working), [chat, runs, working])
  const dayBreaks = useMemo(
    () => dayBreaksOnPage(dayBreaksOf(chat), runs, chat.length, (f) => !!folds.heads.get(f.first)?.open),
    [chat, runs, folds],
  )
  const answerEnds = useMemo(() => answerEndsOf(chat), [chat])
  // Mockup (mail-kinds §4): this session's open asks to the person, read from the Inbox's waiting list
  const waitingMail = useStore((s) => s.mail?.waiting)
  const asks = useMemo(() => (waitingMail ?? []).filter((m) => m.sender.sessionId === sessionId), [waitingMail, sessionId])

  return (
    /* The box the overlay scrollbar is placed in: the scroller's own size, so the thumb floats over its right edge */
    <div
      className={`relative flex min-h-0 flex-col ${yieldSpace ? 'h-0 flex-none overflow-hidden' : 'flex-1'}`}
    >
      <div
        ref={scrollRef}
        onScroll={onScroll}
        /*
        The moment a person touches the conversation, "settling at the bottom" ends right there
        (#31). The same touch is what lets the follow effect read a drop as theirs — a wheel only
        when it turns upward, a pointer (the scrollbar) or a finger for as long as it is held;
        keys are watched on the window, in useChatScroll.ts.
      */
        onWheel={(e) => {
          endLanding()
          if (e.deltaY !== 0) noteInput()
        }}
        onPointerDown={() => {
          endLanding()
          held.current = true
          noteInput()
        }}
        onTouchStart={() => {
          held.current = true
        }}
        onKeyDown={endLanding}
        /* min-h-0: even with overflow-y-auto set, this would stretch itself if it could not shrink */
        /*
         * invisible (visibility:hidden) is only for while it settles into position (see the
         * `settling` comment in useChatScroll.ts, #61). Measuring has to keep happening, so this hides only the picture,
         * not the layout.
         */
        className={`cc-scroll-overlay min-h-0 flex-1 overflow-y-auto px-conversation pt-4 text-md leading-body ${
          bottomPeek ? 'pb-14' : 'pb-4'
        } ${settling ? 'invisible' : ''}`}
        /* The empty space the card will settle onto. Follows size, not state, so there is no
      transition or animation */
        style={bottomPad === undefined ? undefined : { paddingBottom: `${bottomPad}px` }}
        data-testid="chat-stream"
        data-settling={settling || undefined}
      >
        {/*
        Which question the turn being viewed answers — left as a single line so reading a long
        response never requires scrolling back up to check.
      */}
        <StickyUser sticky={sticky} />

        <OlderSentinel sessionId={sessionId} scrollRef={scrollRef} />

        {/*
        No scroll anchoring on the rows. They move with `top` (below), which Chromium's scroll
        anchoring sees (a transform it does not); the virtualizer already keeps the view in
        place when a row above changes size, and anchoring on top of it would move it twice.
      */}
        {/* `data-sized-rows`: how many row heights the scroller holds, read by the #392 scenario */}
        <div
          className="relative w-full [overflow-anchor:none]"
          style={{ height: `${virtualizer.getTotalSize()}px` }}
          data-sized-rows={virtualizer.itemSizeCache.size}
        >
          {virtualizer.getVirtualItems().map((v) => {
            // A row inside a folded run is not drawn: it stands at no height (estimateSize, keys)
            if (folds.hidden[v.index]) return null
            const head = folds.heads.get(v.index)
            const inMotion = mine !== null && v.index > mine.first && v.index <= (folds.heads.get(mine.first)?.fold.last ?? -1)
            return (
            <div
              key={v.key}
              ref={virtualizer.measureElement}
              data-index={v.index}
              /*
              My message stands as far from what follows as from what precedes it (owner,
              2026-10-19): above, the previous row's 12px bottom and this row's 12px top make 24px;
              below, 24px after the time line under the bubble (set off from the bubble as the
              agent's time is: 4px, ChatRow's user row), so the time reads as part of the bubble and the space around the
              pair is the same on both sides.
            */
              /*
              Since the banner takes up space in the flow and pushes the rest of the list down
              by its own height, the original message that was judged to have "fully passed"
              gets pushed back down below the banner, and the same text shows up twice. The
              original is hidden while the banner speaks for that message instead — this uses
              visibility, so its position and size stay the same and the virtual scroller's
              measurements are undisturbed.
            */
              /*
              The line of a folded run stands 8px from an answer bubble above and 8px from one below (owner,
              2026-11-07; after the person's message the row keeps its 24px): the row before it and the line's own row take 4px of bottom
              padding instead of 12, and the line's own 4px stays, so the space is the line's, not the bubbles'.
              A row that is not next to a line keeps the 12px the bubbles stand apart by.
            */
              className={`absolute left-0 w-full min-w-0 ${
                chat[v.index]?.kind === 'user'
                  ? 'pb-6 pt-3'
                  : joinsNext(bubbleOf(chat, v.index))
                    ? ''
                    : folds.heads.has(v.index + 1) || (head && !head.open)
                      ? 'pb-1'
                      : 'pb-3'
              } ${v.index === stickyIndex && sticky.stickyCovers ? 'invisible' : ''} ${
                inMotion ? (mine.kind === 'in' ? 'cc-fade' : 'cc-fade-out') : ''
              } ${
                searchTarget !== null && chat[v.index]?.storedSeq === searchTarget.seq
                  ? 'rounded-md bg-surface-hover/70 ring-1 ring-ink-muted'
                  : ''
              }`}
              data-search-hit={searchTarget !== null && chat[v.index]?.storedSeq === searchTarget.seq ? 'true' : undefined}
              /*
              Placed with `top`, not `transform` (#364). A transform makes every row a stacking
              context, and once a code block in one row scrolls sideways (a composited scroller
              of its own), WebKit composites nearly every later row for overlap: six idle grid
              panels measured 119 layers with a transform, 61 with `top`, and ~22 MB more backing store, kept for as long
              as anything repaints (docs/spikes/2026-10-memory-heavy-store.md §10). Rows only move when
              a size is measured, so `top` costs one positioned layout then, nothing on scroll.
            */
              style={{ top: v.start }}
            >
              {dayBreaks.has(v.index) && <DayDivider label={dayBreaks.get(v.index)!} />}
              {head && (
                <FoldLine
                  fold={head.fold}
                  open={head.open && !head.closing}
                  // Live: the run the turn is in
                  step={head.fold === live ? liveStep(chat, head.fold) : null}
                  onToggle={() => toggleFold(head.fold, head.open)}
                />
              )}
              {(!head || head.open) && (
                <AnswerBubble
                  part={bubbleOf(chat, v.index)}
                  at={answerEnds.has(v.index) ? chat[v.index]?.at : undefined}
                >
                  <ChatRow
                    item={chat[v.index]!}
                    projectRoot={projectRoot}
                    projectId={projectId}
                    sessionId={sessionId}
                    leaving={isLeaving(virtualizer.range, v.index, folds.hidden)}
                  />
                </AnswerBubble>
              )}
            </div>
            )
          })}
        </div>

        {pending && (
          <ApprovalCard sessionId={sessionId} requestId={pending.requestId} detail={pending.detail} />
        )}

        {/* Several question cards can stack up — rendering only one leaves the rest with no way
      to be answered */}
        {questions.map((q) => (
          <QuestionCard
            key={q.requestId}
            sessionId={sessionId}
            requestId={q.requestId}
            questions={q.questions}
          />
        ))}

        {asks.map((m) => (
          <MailAskCard key={m.id} mail={m} />
        ))}

        {working && <ActivityRow sessionId={sessionId} activity={activity} />}
      </div>
      {/* Under the pinned question (z-10) and the thumb, over the rows; they take no pointer, so selecting and scrolling pass through */}
      <div ref={fade.top} className="cc-edge-fade-top" style={{ height: EDGE_FADE_PX }} aria-hidden data-testid="chat-fade-top" />
      <div ref={fade.bottom} className="cc-edge-fade-bottom" style={{ height: EDGE_FADE_PX }} aria-hidden data-testid="chat-fade-bottom" />
      {/*
        The skeleton stands over the list, not in it, from the moment history is asked for until the list has settled
        where it opens (owner, 2026-10-18). In the list it would vanish as the rows arrive while the list stays hidden as
        it settles (#61), leaving the pane blank for a moment between the two; one overlay covers both. It shows
        only after 600ms (cc-skeleton-late); a quicker open is the rows fading in as the list stops hiding.
      */}
      {((reading && !gaveUp) || settling) && (
        <div
          className="pointer-events-none absolute inset-0 z-[6] overflow-hidden px-conversation pt-4"
          data-testid="chat-skeleton-cover"
        >
          <ChatSkeleton late />
        </div>
      )}
      {/* Pressing the thumb is a person taking over, as a press on a native bar is */}
      <OverlayScrollbar
        scrollRef={scrollRef}
        onGrab={() => {
          endLanding()
          held.current = true
          noteInput()
        }}
        testId="chat-scrollbar"
      />
    </div>
  )
}

const BUBBLE_EDGE: Record<BubblePart, string> = {
  solo: 'rounded-bubble border pt-3 pb-3',
  first: 'rounded-t-bubble border border-b-0 pt-3 pb-3',
  mid: 'border-x pb-3',
  last: 'rounded-b-bubble border border-t-0 pb-3',
}

export function AnswerBubble({ part, at, children }: { part: BubblePart | null; at?: number; children: ReactNode }) {
  if (!part) return <>{children}</>
  const ends = part === 'last' || part === 'solo'
  return (
    <>
      {/* flow-root: a first child's top margin (a heading's) stays inside the piece instead of opening a hole above it (#1706) */}
      <div className={`flow-root min-w-0 px-4 ${bubbleLook('theirs')} ${BUBBLE_EDGE[part]}`} data-bubble={part}>
        {children}
      </div>
      {/* When the answer was said, under its last bubble only (`answerEnds`), as a chat app writes it */}
      {ends && at !== undefined && <SaidAt at={at} className="pl-2" />}
    </>
  )
}

/** A day's name across the conversation, between two hairlines, where that day begins */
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

/** How long a run's rows take to fade as it closes; the open fade is `.cc-fade`'s own 160ms */
const FOLD_FADE_MS = 150

/** The number of rows the conversation list pre-renders off screen (on both sides) */
const CHAT_OVERSCAN = 12

/**
 * Whether this row is outside its natural range (the visible rows plus the pre-rendered ones) —
 * only a row held onto because it has an app view is ever rendered like this. That view sends
 * teardown and collapses (M4 B-1, see rangeExtractor above).
 */
function isLeaving(range: { startIndex: number; endIndex: number } | null, index: number, hidden: Uint8Array): boolean {
  return range !== null && rowsBeyond(range, index, hidden, CHAT_OVERSCAN) > CHAT_OVERSCAN
}
