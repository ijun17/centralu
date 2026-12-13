import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { SHUTDOWN_WORDS, type Interruption, type SessionState, type TurnStop } from '@cc/protocol/client'
import { useCapability } from '../app/PlatformProvider.jsx'
import { formatDuration, formatWhen } from '../app/format.js'
import { useAnchoredPlacement } from './anchored.js'

const SIGNAL: Record<SessionState, { glyph: string; tone: string; label: string }> = {
  waiting_approval: { glyph: '●', tone: 'signal', label: 'Awaiting approval' },
  error: { glyph: '✕', tone: 'text-ink-signal', label: 'Error' },
  waiting_input: { glyph: '○', tone: 'text-ink-muted', label: 'Idle' },
  working: { glyph: '◆', tone: 'text-ink-muted breathe', label: 'Working' },
  limited: { glyph: '▬', tone: 'text-ink-faint', label: 'Limit reached' },
  idle: { glyph: '·', tone: 'text-ink-faint', label: 'Idle' },
}

export const stateLabel = (state: SessionState): string => SIGNAL[state].label

export function interruptionLabel(i: Pick<Interruption, 'reason'>): string {
  switch (i.reason) {
    case 'network':
      return 'Stopped: network'
    case 'limit':
      return 'Stopped: usage limit'
    case 'quit':
      return 'Stopped: Centralu quit or restarted'
    case 'shutdown':
      return `Stopped: ${SHUTDOWN_WORDS}`
    case 'interrupted':
      return 'Stopped: interrupted'
    case 'reconnecting':
      return 'Retrying for 5+ min'
  }
}

const waitedFor = (at: number, now: number): string => (at <= now ? 'soon' : `at ${formatWhen(at, now)}`)

export function turnStopLabel(stop: TurnStop, now: number): string {
  switch (stop.kind) {
    case 'wait': {
      const at = stop.interruption.autoContinue?.at
      return at === undefined ? 'Network lost · continues when the network is back' : `Usage limit · continues ${waitedFor(at, now)}`
    }
    case 'stopped': {
      const reset = stop.resetAt !== undefined ? ` · resets ${waitedFor(stop.resetAt, now)}` : ''
      const gaveUp = stop.gaveUpAfter !== undefined ? ` · Centralu gave up after ${stop.gaveUpAfter} ${stop.gaveUpAfter === 1 ? 'try' : 'tries'}` : ''
      return `${interruptionLabel(stop)}${reset}${gaveUp}`
    }
    case 'error':
      return 'Stopped: error'
  }
}

export function StateDot({ state }: { state: SessionState }) {
  const s = SIGNAL[state]
  return (
    <span
      className={`w-2.5 shrink-0 text-center text-2xs leading-none ${s.tone}`}
      title={s.label}
      data-testid={`dot-${state}`}
      aria-label={s.label}
    >
      {s.glyph}
    </span>
  )
}

export function Kbd({
  children,
  live = false,
  mod = false,
  alt = false,
}: {
  children?: ReactNode
  live?: boolean
  mod?: boolean
  alt?: boolean
}) {
  const keys = useCapability('shortcutKeys')
  return (
    <kbd className={`keycap ${live ? 'keycap-live' : ''}`}>
      {mod ? keys.mod : alt ? keys.alt : children}
    </kbd>
  )
}

export const formatWaiting = (ms: number): string => formatDuration(ms, { coarse: true })

export function waitingTone(ms: number): string {
  if (ms > 10 * 60_000) return 'text-ink-signal'
  if (ms > 3 * 60_000) return 'text-ink'
  return 'text-ink-faint'
}

export function Tooltip({
  children,
  content,
  testId,
  className = '',
  placement = 'bottom',
  align = 'left',
}: {
  children: ReactNode
  content: ReactNode
  testId?: string
  className?: string
  placement?: 'bottom' | 'top'
  align?: 'left' | 'right'
}) {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLSpanElement>(null)
  const tipRef = useRef<HTMLSpanElement>(null)
  const pressed = useRef(false)
  const pos = useAnchoredPlacement(anchorRef, tipRef, open, {
    align,
    side: placement === 'top' ? 'above' : 'below',
  })
  useEffect(() => {
    if (!open) return
    const close = (event: Event) => {
      const target = event.target
      const anchor = anchorRef.current
      if (
        target === window ||
        target === document ||
        (target instanceof Element && anchor && target.contains(anchor))
      ) {
        setOpen(false)
      }
    }
    window.addEventListener('scroll', close, true)
    return () => window.removeEventListener('scroll', close, true)
  }, [open])
  return (
    <span
      ref={anchorRef}
      className={`relative inline-flex min-w-0 ${className}`}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => {
        pressed.current = false
        setOpen(false)
      }}
      onMouseDownCapture={() => {
        pressed.current = true
        setOpen(false)
      }}
      onFocusCapture={() => {
        if (!pressed.current) setOpen(true)
      }}
      onBlurCapture={() => setOpen(false)}
    >
      {children}
      {open &&
        createPortal(
        <span
          ref={tipRef}
          role="tooltip"
          data-testid={testId}
          className="pointer-events-none fixed z-50 w-max max-w-64 rounded-md border border-line bg-surface-raised px-2 py-1.5 text-xs leading-body text-ink-muted shadow-(--shadow-popover)"
          style={{ top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? 'visible' : 'hidden' }}
        >
          {content}
        </span>,
          document.body,
        )}
    </span>
  )
}
