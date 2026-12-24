import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent, ReactNode, RefObject } from 'react'
import { shouldMarkRead } from '@cc/core'
import { useStore } from '../../store/store.js'
import { useFocusedSession } from '../../store/selectors.js'
import { Kbd } from '../../components/primitives.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { useSessionAway, useSessionFolder } from '../../store/selectors.js'
import { lazyComponent } from '../../components/lazy.jsx'
import { usePresence } from '../../components/presence.js'
import { MINIAPP_LINK_DROP_EVENT, type MiniappLinkDrop } from '../miniapp-frame/dragRelay.js'
import { paneTakes } from './dragLink.js'
import { ChatStream } from './chat-stream/ChatStream.jsx'
import { SessionStart } from './SessionStart.jsx'
import { MessageBox } from './MessageBox.jsx'
import type { ComposerDrop } from './useComposerDrop.jsx'
import { SessionHeader } from './SessionHeader.jsx'
import { AwayNote, DormantNote, StopNote, useSessionNotes } from './SessionNotes.jsx'
import { EMPTY_CHAT } from './empty.js'
import { UntrustedNotice } from '../project/UntrustedNotice.jsx'
import { COMPOSER_REACH } from './foldedComposer.js'

const FOLD_SHARE = 1 / 6
const UNFOLD_SHARE = 0.16

const RISE_MS = 300

const SLIDE = 'transition-[translate] duration-300 ease-out motion-reduce:transition-none'

const CommandRunnerOverlay = lazyComponent(() =>
  import('./CommandRunner.jsx').then((m) => m.CommandRunnerOverlay),
)

export function SessionView() {
  const session = useFocusedSession()
  const listed = useStore((s) => s.connection === 'connected' || Object.keys(s.sessions).length > 0)

  if (!session) {
    if (!listed) return <div className="flex-1" data-testid="empty-focus-waiting" />
    return (
      <EmptyState
        form="pane"
        className="cc-fade flex-1"
        testId="empty-focus"
        title="Select a project or session"
        hint={
          <>
            <Kbd mod /> <Kbd>I</Kbd> shows everything waiting on you
          </>
        }
      />
    )
  }

  return <SessionPane sessionId={session.id} />
}

export function SessionPane({
  sessionId,
  foldWhenShort = false,
  headerExtra,
  headerDrag,
}: {
  sessionId: string
  foldWhenShort?: boolean
  headerExtra?: ReactNode
  headerDrag?: (e: DragEvent<HTMLElement>) => void
}) {
  const session = useStore((s) => s.sessions[sessionId])
  const chat = useStore((s) => s.chat[sessionId] ?? EMPTY_CHAT)
  const projectRoot = useSessionFolder(sessionId)
  const markRead = useStore((s) => s.markRead)

  const [runOpen, setRunOpen] = useState(false)
  const runPresence = usePresence(runOpen)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [nearComposer, setNearComposer] = useState(false)
  const [overComposer, setOverComposer] = useState(false)
  const [composerFocused, setComposerFocused] = useState(false)
  const [composerMenu, setComposerMenu] = useState(false)
  const [droppedIn, setDroppedIn] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const composerDrop = useRef<ComposerDrop>(null)
  const paneRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const pane = paneRef.current
    if (!pane) return
    const onAppDrop = (e: Event) => {
      const drop = (e as CustomEvent<MiniappLinkDrop>).detail
      e.stopPropagation()
      if (!composerDrop.current?.acceptAppLink(drop)) return
      drop.landed = true
      setDroppedIn(true)
    }
    pane.addEventListener(MINIAPP_LINK_DROP_EVENT, onAppDrop)
    return () => pane.removeEventListener(MINIAPP_LINK_DROP_EVENT, onAppDrop)
  }, [])
  const composerRef = useRef<HTMLDivElement>(null)
  const dockRef = useRef<HTMLDivElement>(null)
  useDockHeight(!!session, paneRef, dockRef, composerRef)
  const away = useSessionAway(sessionId)
  const notes = useSessionNotes(session, away)
  const short = useShortPane(foldWhenShort, paneRef, composerRef, notes.hasButton)
  const fold = short && !notes.hasButton
  const [prevFold, setPrevFold] = useState(fold)
  const [rising, setRising] = useState(false)
  if (prevFold !== fold) {
    setPrevFold(fold)
    const raised = nearComposer || overComposer || composerFocused || composerMenu || droppedIn
    setRising(!fold && !raised && !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  }
  useEffect(() => {
    if (!rising) return
    const t = setTimeout(() => setRising(false), RISE_MS)
    return () => clearTimeout(t)
  }, [rising])
  const composerUp = !fold || nearComposer || overComposer || composerFocused || composerMenu || droppedIn

  const loadHistory = useStore((s) => s.loadHistory)
  const loaded = useStore((s) => !!s.history[sessionId])
  useEffect(() => {
    if (!loaded) void loadHistory(sessionId)
  }, [sessionId, loaded, loadHistory])

  const appFocused = useStore((s) => s.appFocused)
  useEffect(() => {
    if (!session || !appFocused) return
    const t = setTimeout(() => {
      const el = scrollRef.current
      const atBottom = el ? el.scrollHeight - el.scrollTop - el.clientHeight < 40 : true
      if (shouldMarkRead({ focused: useStore.getState().appFocused, atBottom, focusedForMs: 3000 }))
        void markRead(session.id)
    }, 3000)
    return () => clearTimeout(t)
  }, [session, chat.length, markRead, appFocused])

  const markOpened = useStore((s) => s.markOpened)
  const sessionShownId = session?.id
  const shownAppSession = !!session?.appId
  useEffect(() => {
    if (sessionShownId && shownAppSession && appFocused) void markOpened(sessionShownId)
  }, [sessionShownId, shownAppSession, appFocused, markOpened])

  if (!session) return null

  const starting =
    !!session &&
    session.kind === 'worker' &&
    !!session.projectId &&
    !session.appId &&
    session.lastSeq === 0 &&
    (loaded || !session.machine) &&
    chat.length === 0

  return (
    <section
      ref={paneRef}
      className={`relative flex min-h-0 min-w-0 flex-1 flex-col bg-surface-floor ${fold || rising ? 'overflow-clip' : ''}`}
      data-testid="session-view"
      onMouseMove={
        foldWhenShort
          ? (e) => {
              const r = e.currentTarget.getBoundingClientRect()
              setNearComposer(e.clientY > r.bottom - COMPOSER_REACH)
            }
          : undefined
      }
      onMouseLeave={
        foldWhenShort
          ? () => {
              setNearComposer(false)
              setDroppedIn(false)
            }
          : undefined
      }
      onDragOver={(e) => {
        if (!paneTakes(e.dataTransfer.types)) return
        if (takesItself(e.target)) {
          setDragOver(false)
          return
        }
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false)
      }}
      onDrop={(e) => {
        if (!paneTakes(e.dataTransfer.types)) return
        setDragOver(false)
        if (takesItself(e.target)) return
        e.preventDefault()
        void composerDrop.current?.accept(e.dataTransfer).then((landed) => {
          if (landed) setDroppedIn(true)
        })
      }}
    >
      {dragOver && (
        <div
          className="pointer-events-none absolute inset-0 z-10 rounded-lg border border-ink-muted"
          aria-hidden
          data-testid="pane-drop-target"
        />
      )}
      <SessionHeader
        session={session}
        projectRoot={projectRoot}
        runOpen={runOpen}
        setRunOpen={setRunOpen}
        headerExtra={headerExtra}
        headerDrag={headerDrag}
        stop={notes.stop}
      />

      <UntrustedNotice projectId={session.projectId} className="shrink-0 border-b border-line-chrome px-4 py-1.5" />

      {starting && session?.projectId && (
        <SessionStart sessionId={sessionId} projectId={session.projectId} tool={session.tool} />
      )}
      <ChatStream
        yieldSpace={starting}
        folded={fold}
        dockUp={composerUp}
        scrollRef={scrollRef}
        chat={chat}
        pending={session.pendingApproval}
        questions={session.pendingQuestions}
        sessionId={session.id}
        projectRoot={projectRoot}
        working={session.state === 'working'}
      />

      <div className="pointer-events-none absolute inset-x-0 bottom-0 top-10 z-20 flex flex-col">
        <div ref={dockRef} className="mt-auto">
          <div className={`px-conversation ${SLIDE} ${composerUp ? 'translate-y-0' : 'translate-y-(--composer-height)'}`}>
            {away ? <AwayNote machine={session.machine ?? null} /> : notes.dormant && <DormantNote sessionId={session.id} />}
            <StopNote key={session.id} sessionId={session.id} stop={notes.stop} />
          </div>
          <div
            className={`${fold ? SLIDE : rising ? 'cc-composer-rise' : ''} ${
              composerUp ? 'translate-y-0 [--card-shadow:var(--shadow-dock-raised)]' : 'translate-y-full [--card-shadow:none]'
            }`}
            ref={composerRef}
            data-testid="composer-shell"
            data-up={fold ? composerUp || undefined : undefined}
            onMouseEnter={() => setOverComposer(true)}
            onMouseLeave={() => setOverComposer(false)}
            onFocusCapture={() => setComposerFocused(true)}
            onBlurCapture={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) setComposerFocused(false)
            }}
          >
            <MessageBox sessionId={session.id} onMenuOpenChange={setComposerMenu} dropRef={composerDrop} />
          </div>
        </div>
      </div>

      {runPresence.shown && session.projectId && (
        <CommandRunnerOverlay
          projectId={session.projectId}
          sessionId={session.id}
          leaving={runPresence.leaving}
          onClose={() => setRunOpen(false)}
        />
      )}
    </section>
  )
}

const takesItself = (at: EventTarget): boolean => at instanceof Element && at.closest('[data-composer-card]') !== null

function useDockHeight(
  drawn: boolean,
  paneRef: RefObject<HTMLElement | null>,
  dockRef: RefObject<HTMLDivElement | null>,
  composerRef: RefObject<HTMLDivElement | null>,
) {
  useLayoutEffect(() => {
    const pane = paneRef.current
    const dock = dockRef.current
    const composer = composerRef.current
    if (!drawn || !pane || !dock || !composer) return
    const measure = () => {
      pane.style.setProperty('--dock-height', `${dock.offsetHeight}px`)
      pane.style.setProperty('--composer-height', `${composer.offsetHeight}px`)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(dock)
    return () => ro.disconnect()
  }, [drawn, paneRef, dockRef, composerRef])
}

function useShortPane(
  enabled: boolean,
  paneRef: RefObject<HTMLElement | null>,
  composerRef: RefObject<HTMLDivElement | null>,
  held: boolean,
): boolean {
  const [short, setShort] = useState(false)
  useLayoutEffect(() => {
    const pane = paneRef.current
    const shell = composerRef.current
    if (!enabled || !pane || !shell) {
      setShort(false)
      return
    }
    if (held) return
    const measure = () => {
      const paneH = pane.offsetHeight
      const restH = restingHeight(shell)
      if (paneH <= 0 || restH <= 0) return
      const share = restH / paneH
      setShort((was) => (was ? share > UNFOLD_SHARE : share > FOLD_SHARE))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(pane)
    ro.observe(shell)
    return () => ro.disconnect()
  }, [enabled, held, paneRef, composerRef])
  return enabled && short
}

function restingHeight(shell: HTMLElement): number {
  const input = shell.querySelector('textarea')
  if (!input) return shell.offsetHeight
  const style = getComputedStyle(input)
  const oneLine = Math.max(parseFloat(style.minHeight), parseFloat(style.lineHeight) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom))
  return shell.offsetHeight - input.offsetTop - Math.max(0, input.offsetHeight - oneLine)
}
