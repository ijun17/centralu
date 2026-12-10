import { useLayoutEffect, useMemo, useState, type ComponentPropsWithRef, type ReactNode, type RefObject } from 'react'
import { EDGE } from '../../components/anchored.js'
import { focusablesIn, trapTarget } from '../../components/dialogFocus.js'
import { Kbd } from '../../components/primitives.jsx'
import { useStore } from '../../store/store.js'
import { SessionPane } from '../session/SessionView.jsx'
import { mailPane, type PaneShows } from './inboxList.js'
import { MailView } from './MailView.jsx'
import { replyMode } from './replyMode.js'
import { WaitingMail } from './WaitingMail.jsx'

/** The panel's width with the pane beside the list (design C, B17): the list's 320px and the pane's room; InboxPanel's `w-[880px]` is this */
export const INBOX_WIDE = 880

/** `wide`: the list and the pane beside it; `narrow`: the list alone; `covered`: narrow, the pane over the list */
export const INBOX_LAYOUTS = ['wide', 'narrow', 'covered'] as const

/**
 * The Inbox's panel (design §8, B17): a 14px card, its rows rounded inside a 4px inset, the row the keys are on filled (no edge
 * bar). Wide, the list keeps 320px and the pane takes the rest; the pane sits over a box of its own, so what it holds never sizes
 * the panel: the list does, from 420px up to the panel's most (600px, `Inbox.tsx`). `className` places it.
 */
export function InboxPanel({
  layout,
  header,
  list,
  pane,
  className = '',
  ...rest
}: { layout: (typeof INBOX_LAYOUTS)[number]; header: ReactNode; list: ReactNode; pane: ReactNode } & Omit<ComponentPropsWithRef<'div'>, 'children'>) {
  const paneBox = (
    <div className="relative min-h-105 min-w-0 flex-1" data-testid="inbox-right">
      <div className="absolute inset-0 flex flex-col">{pane}</div>
    </div>
  )
  return (
    <div
      className={`flex ${layout === 'wide' ? 'w-[880px]' : 'w-[560px]'} flex-col overflow-hidden rounded-bubble border border-line bg-surface-side shadow-(--shadow-modal) ${className}`}
      data-layout={layout === 'wide' ? 'wide' : 'narrow'}
      {...rest}
    >
      {layout !== 'covered' && header}
      {layout === 'wide' ? (
        <div className="flex min-h-105 flex-1" data-testid="inbox-split">
          <div className="flex w-80 shrink-0 flex-col border-r border-line">{list}</div>
          {paneBox}
        </div>
      ) : layout === 'covered' ? (
        paneBox
      ) : (
        list
      )}
    </div>
  )
}

/** The list's title, how many wait, and its keys: Choose while the mail shown has choices, Done off a mail (#2233: D opens one) */
export function InboxHeader({ count, choices, done }: { count: number; choices: number; done: boolean }) {
  return (
    <header className="flex flex-wrap items-baseline gap-x-2 gap-y-1.5 border-b border-line px-4 py-2.5">
      <h2 className="text-sm font-medium text-ink">Waiting</h2>
      <span className="readout text-xs text-ink-faint" data-testid="inbox-count">
        {count}
      </span>
      {/* Narrow, the hints wrap a key with its word, never between them */}
      <span className="ml-auto flex flex-wrap items-center justify-end gap-1 text-2xs text-ink-faint">
        <Hint keys={['↑', '↓']} word="Move" />
        <Hint keys={['↵']} word="Open" />
        {choices > 0 && <Hint keys={[`1-${choices}`]} word="Choose" />}
        {done && <Hint keys={['D']} word="Done" />}
        <Hint keys={['esc']} word="Close" />
      </span>
    </header>
  )
}

/**
 * What the pane beside the list shows (B17): a session's pane for its row; for a mail, the pane of the session it is between the
 * person and, the mail's reply box its composer when the mail is to the person, and the mail at its foot while it waits on them;
 * a mail with no session here, as one mail. Nothing to show leaves the floor.
 */
export function InboxPane({ shows, onOpenSession, onBack }: { shows: PaneShows | null; onOpenSession: (id: string) => void; onBack?: () => void }) {
  const answer = useStore((s) => s.answerMail)
  const m = shows?.kind === 'mail' ? shows.mail : null
  const pane = m ? mailPane(m) : null
  const sessionId = shows?.kind === 'session' ? shows.id : (pane?.sessionId ?? null)
  const here = useStore((s) => sessionId !== null && !!s.sessions[sessionId])
  // One mode per mail, so the composer is not handed a new one on every draw
  const reply = useMemo(() => (m && pane?.reply ? replyMode(m, answer) : undefined), [m, pane?.reply, answer])
  if (sessionId !== null && here) {
    return (
      <SessionPane
        key={sessionId}
        sessionId={sessionId}
        header="compact"
        onOpenSession={() => onOpenSession(sessionId)}
        onBack={onBack}
        composer={reply}
        asks={m && pane?.waits ? <WaitingMail key={m.id} mail={m} /> : undefined}
      />
    )
  }
  if (m && shows?.kind === 'mail') return <MailView key={m.id} mail={m} replies={shows.replies} onBack={onBack} />
  return <div className="flex-1 bg-surface-floor" />
}

function Hint({ keys, word }: { keys: string[]; word: string }) {
  return (
    <span className="flex items-center gap-1">
      {keys.map((k) => (
        <Kbd key={k}>{k}</Kbd>
      ))}{' '}
      {word}
    </span>
  )
}

/**
 * How wide the panel may be: from where it hangs (under the capsule) to EDGE short of the window's right edge (#2455). It
 * narrows rather than shifts, so it stays under the capsule it drops from. Layout pixels: the rect is zoomed (anchored.ts)
 */
export function useRoomRight(panel: RefObject<HTMLElement | null>, shown: boolean): number | null {
  const [room, setRoom] = useState<number | null>(null)
  useLayoutEffect(() => {
    if (!shown) return
    const read = () => {
      const from = panel.current?.offsetParent?.getBoundingClientRect().left
      if (from === undefined) return
      const zoom = Number(getComputedStyle(document.documentElement).getPropertyValue('--text-zoom')) || 1
      setRoom(Math.floor((window.innerWidth - from) / zoom) - EDGE)
    }
    read()
    window.addEventListener('resize', read)
    return () => window.removeEventListener('resize', read)
  }, [panel, shown])
  return room
}

const PANE = '[data-testid="inbox-right"]'

/**
 * Where Tab goes in the open Inbox (B17): into the pane at its text box, through the pane's other controls, then the list's, and
 * round, so focus never reaches what is behind it; Shift+Tab the other way. From the panel itself, the text box first.
 */
export function inboxTabTarget(panel: HTMLElement, back: boolean): HTMLElement | null {
  const all = focusablesIn(panel)
  const pane = panel.querySelector(PANE)
  const inPane = all.filter((el) => pane?.contains(el))
  const box = inPane.find((el) => el.tagName === 'TEXTAREA')
  const order = [...(box ? [box] : []), ...inPane.filter((el) => el !== box), ...all.filter((el) => !pane?.contains(el))]
  const active = document.activeElement
  return trapTarget(order, active && panel.contains(active) && active !== panel ? active : panel, panel, back)
}

/**
 * The Allow or Deny a key presses for the cursor's session (#543, FR-17): its row's own button where the row shows one, else the
 * approval card of that session's pane beside or over the list. Pressed only while enabled, so a key answers what a click would.
 */
export function approvalButton(panel: HTMLElement, sessionId: string, answer: 'allow' | 'deny', paneIsTheSession: boolean): HTMLButtonElement | null {
  const row = panel.querySelector<HTMLButtonElement>(`[data-row-answer="${answer}"][data-session="${CSS.escape(sessionId)}"]`)
  if (row || !paneIsTheSession) return row
  return panel.querySelector<HTMLButtonElement>(`${PANE} [data-testid="approve-${answer}"]`)
}
