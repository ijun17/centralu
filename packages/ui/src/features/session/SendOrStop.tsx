import { useLayoutEffect, useRef, type RefObject } from 'react'
import { interruptNotice } from '@cc/core'
import { IconButton } from '../../components/IconButton.jsx'
import { RingIcon, StopIcon } from '../../components/icons.jsx'
import { currentStop } from '../../store/selectors.js'
import { useStore } from '../../store/store.js'
import { SendButton } from './ComposerCard.jsx'

const SETTLE_MS = 500

export type ButtonShown = RefObject<{ button: string; since: number } | null>

export function SendOrStop({
  sessionId,
  empty,
  blocked,
  testId,
  shown,
}: {
  sessionId: string
  empty: boolean
  blocked: boolean
  testId: string
  shown: ButtonShown
}) {
  const stops = useStore((s) => s.sessions[sessionId]?.state === 'working') && empty
  const button = stops ? 'stop' : testId
  const place = useRef<HTMLSpanElement>(null)
  const pressedAt = useRef(0)
  const enabled = stops || !blocked
  const drawn = useRef({ button, enabled })
  const leaves = drawn.current.button !== button || (drawn.current.enabled && !enabled)
  const hadFocus = leaves && !!place.current?.contains(document.activeElement)
  useLayoutEffect(() => {
    drawn.current = { button, enabled }
    if (shown.current?.button !== button) shown.current = { button, since: shown.current ? performance.now() : -Infinity }
    if (hadFocus) place.current?.closest('form')?.querySelector('textarea')?.focus({ preventScroll: true })
  }, [button, enabled, hadFocus, shown])
  return (
    <span
      ref={place}
      className="flex shrink-0"
      onPointerDownCapture={() => {
        pressedAt.current = performance.now()
      }}
      onMouseDownCapture={(e) => e.preventDefault()}
      onClickCapture={(e) => {
        const byHand = e.detail > 0
        if (!byHand || pressedAt.current - (shown.current?.since ?? 0) >= SETTLE_MS) return
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <span key={button} className="cc-fade flex">
        {stops ? <StopButton sessionId={sessionId} /> : <SendButton disabled={blocked} testId={testId} />}
      </span>
    </span>
  )
}

function StopButton({ sessionId }: { sessionId: string }) {
  const notice = useStore((s) => interruptNotice(s.sessions[sessionId]?.backgroundTasks ?? []))
  const stopping = useStore((s) => {
    const stop = currentStop(s, sessionId)
    return stop !== undefined && stop.failed === undefined
  })
  return (
    <IconButton
      label={stopping ? 'Stopping…' : notice ? `Stop the turn — ${notice.charAt(0).toLowerCase()}${notice.slice(1)}` : 'Stop the turn'}
      onClick={() => void useStore.getState().interrupt(sessionId)}
      busy={stopping}
      testId="turn-stop"
      placement="top"
      align="right"
      lit
      className="shrink-0"
    >
      <span className="relative flex size-[15px] items-center justify-center">
        {stopping && (
          <span className="cc-spin absolute inset-0">
            <RingIcon dashed size={15} />
          </span>
        )}
        <StopIcon size={stopping ? 7 : 12} />
      </span>
    </IconButton>
  )
}
