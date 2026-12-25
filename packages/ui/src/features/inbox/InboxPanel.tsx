import { memo, useLayoutEffect, useState, type ComponentPropsWithRef, type ReactNode, type RefObject } from 'react'
import { EDGE } from '../../components/anchored.js'
import { focusablesIn, trapTarget } from '../../components/dialogFocus.js'
import { Kbd } from '../../components/primitives.jsx'
import type { PaneShows } from './inboxList.js'
import { MailView } from './MailView.jsx'

export const INBOX_WIDE = 880
const INBOX_NARROW = 560

export const besideOrAcross = (room: { right: number; window: number }) => ({
  maxWidth: room.window,
  left: Math.min(0, room.right - Math.min(INBOX_NARROW, room.window)),
})

export const INBOX_LAYOUTS = ['wide', 'narrow', 'covered'] as const

export function InboxPanel({
  layout,
  header,
  list,
  pane,
  className = '',
  style,
  ...rest
}: { layout: (typeof INBOX_LAYOUTS)[number]; header: ReactNode; list: ReactNode; pane: ReactNode } & Omit<ComponentPropsWithRef<'div'>, 'children'>) {
  const paneBox = (
    <div className="relative min-h-0 min-w-0 flex-1" data-testid="inbox-right">
      <div className="absolute inset-0 flex flex-col">{pane}</div>
    </div>
  )
  return (
    <div
      className={`flex flex-col overflow-hidden rounded-bubble border border-line bg-surface-side shadow-(--shadow-modal) ${className}`}
      style={{ width: layout === 'wide' ? INBOX_WIDE : INBOX_NARROW, ...style }}
      data-layout={layout === 'wide' ? 'wide' : 'narrow'}
      {...rest}
    >
      {layout !== 'covered' && header}
      {layout === 'wide' ? (
        <div className="flex min-h-0 flex-1" data-testid="inbox-split">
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

export function InboxHeader({ count, choices, done }: { count: number; choices: number; done: boolean }) {
  return (
    <header className="flex flex-wrap items-baseline gap-x-2 gap-y-1.5 border-b border-line px-4 py-2.5">
      <h2 className="text-sm font-medium text-ink">Waiting</h2>
      <span className="readout text-xs text-ink-faint" data-testid="inbox-count">
        {count}
      </span>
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

export const InboxPane = memo(function InboxPane({ shows, onOpenSession, onBack }: { shows: PaneShows | null; onOpenSession: (id: string) => void; onBack?: () => void }) {
  if (!shows) return null
  return (
    <div key={shows.mail.id} className="cc-fade flex min-h-0 flex-1 flex-col">
      <MailView shows={shows} onOpenSession={onOpenSession} onBack={onBack} />
    </div>
  )
})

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

export function useRoomRight(panel: RefObject<HTMLElement | null>, shown: boolean): { right: number; window: number } | null {
  const [room, setRoom] = useState<{ right: number; window: number } | null>(null)
  useLayoutEffect(() => {
    if (!shown) return
    const read = () => {
      const from = panel.current?.offsetParent?.getBoundingClientRect().left
      if (from === undefined) return
      const zoom = Number(getComputedStyle(document.documentElement).getPropertyValue('--text-zoom')) || 1
      const next = { right: Math.floor((window.innerWidth - from) / zoom) - EDGE, window: Math.floor(window.innerWidth / zoom) - 2 * EDGE }
      setRoom((was) => (was?.right === next.right && was.window === next.window ? was : next))
    }
    const besideCapsule = new ResizeObserver(read)
    for (const el of panel.current?.offsetParent?.parentElement?.children ?? []) besideCapsule.observe(el)
    read()
    window.addEventListener('resize', read)
    return () => {
      besideCapsule.disconnect()
      window.removeEventListener('resize', read)
    }
  }, [panel, shown])
  return room
}

const PANE = '[data-testid="inbox-right"]'

export function inboxTabTarget(panel: HTMLElement, back: boolean): HTMLElement | null {
  const all = focusablesIn(panel)
  const pane = panel.querySelector(PANE)
  const inPane = all.filter((el) => pane?.contains(el))
  const box = inPane.find((el) => el.tagName === 'TEXTAREA') ?? inPane.find((el) => el.matches('[data-testid^="mail-ask-choices-"][data-testid$="-own"]'))
  const order = [...(box ? [box] : []), ...inPane.filter((el) => el !== box), ...all.filter((el) => !pane?.contains(el))]
  const active = document.activeElement
  return trapTarget(order, active && panel.contains(active) && active !== panel ? active : panel, panel, back)
}

export function approvalButton(panel: HTMLElement, sessionId: string, answer: 'allow' | 'deny', paneIsTheSession: boolean): HTMLButtonElement | null {
  const row = panel.querySelector<HTMLButtonElement>(`[data-row-answer="${answer}"][data-session="${CSS.escape(sessionId)}"]`)
  if (row || !paneIsTheSession) return row
  return panel.querySelector<HTMLButtonElement>(`${PANE} [data-testid="approve-${answer}"]`)
}
