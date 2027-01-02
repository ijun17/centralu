import { useCallback, useEffect, useRef, useState, type HTMLAttributes, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { SHUTDOWN_WORDS, isLossAlone, turnStop, type Interruption, type SessionState, type TurnStop } from '@cc/protocol/client'
import { useCapability } from '../app/PlatformProvider.jsx'
import { formatWhen } from '../app/format.js'
import { useAnchoredPlacement } from './anchored.js'
import { focusIsGivenBack } from './focusReturn.js'

const SIGNAL: Record<SessionState, { glyph: string; tone: string; label: string }> = {
  waiting_approval: { glyph: '●', tone: 'signal', label: 'Awaiting approval' },
  error: { glyph: '✕', tone: 'text-ink-signal', label: 'Error' },
  waiting_input: { glyph: '○', tone: 'text-ink-muted', label: 'Idle' },
  working: { glyph: '◆', tone: 'text-ink-muted breathe', label: 'Working' },
  limited: { glyph: '▬', tone: 'text-ink-faint', label: 'Limit reached' },
  idle: { glyph: '·', tone: 'text-ink-faint', label: 'Idle' },
}

export const stateLabel = (state: SessionState): string => SIGNAL[state].label

export function interruptionLabel({ reason }: Pick<Interruption, 'reason'>): string {
  switch (reason) {
    case 'network':
      return 'Stopped: network'
    case 'limit':
      return 'Stopped: usage limit'
    case 'sign_in':
      return 'Stopped: sign-in lost'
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

export const waitedFor = (at: number, now: number): string => (at <= now ? 'soon' : `at ${formatWhen(at, now)}`)

export const gaveUpWords = (tries: number): string => `Centralu gave up after ${tries} ${tries === 1 ? 'try' : 'tries'}`

const NOT_DELIVERED = ' · message not delivered'

export function turnStopLabel(stop: TurnStop, now: number): string {
  switch (stop.kind) {
    case 'wait': {
      const at = stop.interruption.autoContinue?.at
      const wait = stop.interruption.reason === 'sign_in' ? 'Sign-in lost · continues when you sign in again' : at === undefined ? 'Network lost · continues when the network is back' : `Usage limit · continues ${waitedFor(at, now)}`
      return `${wait}${stop.interruption.undelivered ? NOT_DELIVERED : ''}`
    }
    case 'stopped': {
      if (isLossAlone(stop)) return stop.error ? `Stopped: error${NOT_DELIVERED}` : 'Stopped: message not delivered'
      const reset = stop.resetAt !== undefined ? ` · resets ${waitedFor(stop.resetAt, now)}` : ''
      const gaveUp = stop.gaveUpAfter !== undefined ? ` · ${gaveUpWords(stop.gaveUpAfter)}` : ''
      return `${interruptionLabel(stop)}${reset}${gaveUp}${stop.undelivered ? NOT_DELIVERED : ''}`
    }
    case 'error':
      return 'Stopped: error'
  }
}

export function whyStopped(s: { state: SessionState; interruption?: Interruption | null }): string | null {
  const stop = turnStop(s)
  if (stop && stop.kind !== 'error') return turnStopLabel(stop, Date.now())
  return s.interruption?.reason === 'reconnecting' ? interruptionLabel(s.interruption) : null
}

export const inSentence = (words: string): string => words.charAt(0).toLowerCase() + words.slice(1)

export function StateDot({ state, label = stateLabel(state) }: { state: SessionState; label?: string }) {
  const s = SIGNAL[state]
  return (
    <span
      className={`w-2.5 shrink-0 text-center text-2xs leading-none ${s.tone}`}
      title={label}
      data-testid={`dot-${state}`}
      aria-label={label}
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

type TipProps = { content: ReactNode; testId?: string; placement?: 'bottom' | 'top'; align?: 'left' | 'right' }
export type TipAnchor = Pick<HTMLAttributes<HTMLElement>, 'className' | 'aria-label'> & {
  as?: 'span' | 'session-mark' | 'session-fold' | 'session-actions' | 'project-fold' | 'project-counts' | 'project-actions'
  [data: `data-${string}`]: string | undefined
}

function Tip({ anchorRef, close: shut, content, testId, placement = 'bottom', align = 'left' }: TipProps & { anchorRef: RefObject<HTMLElement | null>; close: () => void }) {
  const tipRef = useRef<HTMLElement>(null)
  const pos = useAnchoredPlacement(anchorRef, tipRef, true, {
    align,
    side: placement === 'top' ? 'above' : 'below',
  })
  useEffect(() => {
    const close = (event: Event) => {
      const target = event.target
      const anchor = anchorRef.current
      if (anchor?.contains(document.activeElement)) return
      if (
        target === window ||
        target === document ||
        (target instanceof Element && anchor && target.contains(anchor))
      ) {
        shut()
      }
    }
    window.addEventListener('scroll', close, true)
    return () => window.removeEventListener('scroll', close, true)
  }, [anchorRef, shut])
  return createPortal(
    <tool-tip
      ref={tipRef}
      role="tooltip"
      data-testid={testId}
      className="pointer-events-none fixed z-50 w-max max-w-64 rounded-md border border-line bg-surface-raised px-2 py-1.5 text-xs leading-body text-ink-muted shadow-(--shadow-popover)"
      style={{ top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? 'visible' : 'hidden' }}
    >
      {content}
    </tool-tip>,
    document.body,
  )
}

export function Tooltip({ as: Anchor = 'span', children, content, testId, className = '', placement, align, ...anchor }: TipAnchor & TipProps & { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLElement>(null)
  const pressed = useRef<Element | null>(null)
  const close = useCallback(() => setOpen(false), [])
  return (
    <Anchor
      {...anchor}
      ref={anchorRef}
      className={`relative inline-flex min-w-0 ${className}`}
      onMouseEnter={() => setOpen(true)}
      onMouseOver={() => {
        const replacedUnderPointer = pressed.current?.isConnected === false
        if (!replacedUnderPointer) return
        pressed.current = null
        setOpen(true)
      }}
      onMouseLeave={() => {
        pressed.current = null
        setOpen(false)
      }}
      onMouseDownCapture={() => {
        pressed.current = anchorRef.current?.firstElementChild ?? null
        setOpen(false)
      }}
      onClickCapture={() => setOpen(false)}
      onFocusCapture={() => {
        if (!pressed.current && !focusIsGivenBack()) setOpen(true)
      }}
      onBlurCapture={() => setOpen(false)}
    >
      {children}
      {open && <Tip anchorRef={anchorRef} close={close} content={content} testId={testId} placement={placement} align={align} />}
    </Anchor>
  )
}
