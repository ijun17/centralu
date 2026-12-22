import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { WaitingCounts } from '@cc/core'
import { useStore } from '../../store/store.js'
import type { Notice } from '../../store/state/notifications.js'
import { MailIcon } from '../../components/icons.jsx'
import { mailWaiting } from '../../store/mail.js'

export const PEEK_MS = 5000

export function InboxPill({ counts, onOpen, title }: { counts: WaitingCounts; onOpen: () => void; title: string }) {
  const peek = useNoticePeek()
  const mailAsks = useStore((s) => mailWaiting(s.mail))
  const total = counts.approval + counts.input + counts.error + mailAsks
  const answers = counts.approval > 0 || mailAsks > 0
  const tone = answers || counts.error > 0 ? 'signal' : total > 0 ? 'text-ink-muted' : 'text-ink-faint'
  const edge = counts.error > 0 ? 'border-dashed border-ink-signal' : answers ? 'border-solid border-ink-signal' : 'border-solid border-line'
  const fill = answers ? 'bg-ink-signal/12' : 'bg-surface-hover/30 group-hover:bg-surface-hover/60'
  const hops = answers && !peek
  const [hopping, setHopping] = useState(hops)
  if (hops && !hopping) setHopping(true)
  return (
    <button
      type="button"
      className="group flex h-7 min-w-0 items-center justify-center rounded-full"
      onClick={onOpen}
      data-testid="counter"
      title={title}
      data-edge={counts.error > 0 ? 'error' : counts.approval > 0 ? 'approval' : mailAsks > 0 ? 'question' : undefined}
      data-hop={answers || undefined}
      aria-label={`${total} waiting`}
    >
      <span
        data-testid="counter-capsule"
        className={`flex h-7 min-w-0 items-center justify-center rounded-full border ${edge} ${fill} px-2.5 transition-colors ${tone} ${hopping ? 'cc-hop' : ''}`}
        onAnimationIteration={(e) => {
          if (e.target === e.currentTarget && !hops) setHopping(false)
        }}
      >
        <MailIcon size={20} />
        <span className="readout ml-1.5 shrink-0 translate-y-px text-sm leading-none" data-testid="count-waiting">
          {total}
        </span>
        <PeekLine text={peek ? peekText(peek.notice) + (peek.more > 0 ? ` · ${peek.more} more` : '') : null} />
      </span>
    </button>
  )
}

const GROW_MS = 320

function PeekLine({ text }: { text: string | null }) {
  const [shown, setShown] = useState<string | null>(text)
  const [open, setOpen] = useState(false)
  const [width, setWidth] = useState(0)
  const inner = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (text) {
      setShown(text)
      return
    }
    setOpen(false)
    const t = setTimeout(() => setShown(null), GROW_MS)
    return () => clearTimeout(t)
  }, [text])
  useLayoutEffect(() => {
    if (!text || shown !== text || !inner.current) return
    setWidth(inner.current.scrollWidth)
    const f = requestAnimationFrame(() => setOpen(true))
    return () => cancelAnimationFrame(f)
  }, [text, shown])
  return (
    <span
      className="translate-y-px overflow-hidden whitespace-nowrap text-xs text-ink [text-shadow:none]"
      style={{
        width: open ? width : 0,
        marginLeft: open ? 8 : 0,
        opacity: open ? 1 : 0,
        transition: `width ${GROW_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1), margin-left ${GROW_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity ${GROW_MS}ms ease`,
      }}
      data-testid="inbox-peek"
      data-open={open || undefined}
      aria-live="polite"
    >
      <span ref={inner} className="block truncate">
        {shown ?? ''}
      </span>
    </span>
  )
}

function peekText(n: Notice): string {
  switch (n.kind) {
    case 'done':
      return `${n.name} finished`
    case 'approval':
      return `${n.name} asks for approval`
    case 'agent_start':
      return `${n.name} wants to start an agent`
    case 'error':
      return `${n.name} hit an error`
    case 'question':
      return `${n.name} asks you a question`
  }
}

function useNoticePeek(): Peek | null {
  const notices = useStore((s) => s.notices)
  const appFocused = useStore((s) => s.appFocused)
  const seen = useRef<Set<string> | null>(null)
  const held = useRef<Notice[]>([])
  const [peek, setPeek] = useState<Peek | null>(null)
  useEffect(() => {
    const next = arrivedNotices(seen.current, notices)
    seen.current = next.seen
    if (next.fresh.length === 0) return
    held.current.push(...next.fresh)
  }, [notices])
  useEffect(() => {
    if (!appFocused || held.current.length === 0) return
    const waiting = held.current
    held.current = []
    if (waiting.length === 0) return
    const newest = waiting.reduce((a, b) => (b.at >= a.at ? b : a))
    setPeek({ notice: newest, more: waiting.length - 1, at: Date.now() })
  }, [notices, appFocused])
  useEffect(() => {
    if (!peek) return
    const t = setTimeout(() => setPeek(null), PEEK_MS)
    return () => clearTimeout(t)
  }, [peek])
  return peek
}

type Peek = { notice: Notice; more: number; at: number }

export function arrivedNotices(seen: Set<string> | null, notices: Notice[]): { fresh: Notice[]; seen: Set<string> } {
  const key = (n: Notice) => `${n.sessionId}:${n.kind}:${n.at}`
  return { fresh: seen ? notices.filter((n) => !seen.has(key(n))) : [], seen: new Set(notices.map(key)) }
}
