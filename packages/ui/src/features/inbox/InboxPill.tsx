import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { WaitingCounts } from '@cc/core'
import { oneLineText } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import { MailIcon, TOP_BAR_ICON } from '../../components/icons.jsx'

const PEEK_MS = 5000

const PEEK_CHARS = 80

export function InboxPill({ counts, onOpen, title }: { counts: WaitingCounts; onOpen: () => void; title: string }) {
  const peek = useRaisedPeek()
  const { total } = counts
  const answers = counts.answers > 0
  const tone = answers ? 'text-ink-signal' : counts.stops > 0 ? 'signal' : total > 0 ? 'text-ink-muted' : 'text-ink-faint'
  const edge = counts.stops > 0 ? 'border-dashed border-ink-signal' : answers ? 'border-solid border-ink-signal' : 'border-solid border-line'
  const fill = answers ? 'bg-mark-waiting' : 'bg-surface-hover/30 group-hover:bg-surface-hover/60'
  const hops = answers && !peek
  const [hopping, setHopping] = useState(hops)
  if (hops && !hopping) setHopping(true)
  return (
    <inbox-button count={total} state={counts.stops > 0 ? 'stopped' : answers ? 'waiting' : undefined} className="flex min-w-min">
      <button
        type="button"
        className="group flex h-7 min-w-min items-center justify-center rounded-full"
        onClick={onOpen}
        data-testid="counter"
        title={title}
        aria-label={`${total} waiting`}
      >
        <span
          data-testid="counter-capsule"
          className={`grid h-7 min-w-min grid-cols-[auto_auto_minmax(0,auto)] items-center justify-center rounded-full border ${edge} ${fill} px-2.5 transition-colors ${tone} ${hopping ? 'cc-hop' : ''}`}
          onAnimationIteration={(e) => {
            if (e.target === e.currentTarget && !hops) setHopping(false)
          }}
        >
          <MailIcon size={TOP_BAR_ICON} />
          <span className="readout ml-1.5 shrink-0 text-md leading-none" data-testid="count-waiting">
            {total}
          </span>
          <PeekLine text={peek ? oneLineText(peek.line, PEEK_CHARS) + (peek.more > 0 ? ` · ${peek.more} more` : '') : null} />
        </span>
      </button>
    </inbox-button>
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
      className="max-w-full translate-y-px overflow-hidden whitespace-nowrap text-xs text-ink [text-shadow:none]"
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

function useRaisedPeek(): Peek | null {
  const raised = useStore((s) => s.raised)
  const appFocused = useStore((s) => s.appFocused)
  const [peek, setPeek] = useState<Peek | null>(null)
  useEffect(() => {
    if (!appFocused || raised.length === 0) return
    const still = useStore.getState().takeRaised()
    const newest = still.at(-1)
    if (newest) setPeek({ line: newest.line, more: still.length - 1 })
  }, [raised, appFocused])
  useEffect(() => {
    if (!peek) return
    const t = setTimeout(() => setPeek(null), PEEK_MS)
    return () => clearTimeout(t)
  }, [peek])
  return peek
}

type Peek = { line: string; more: number }
