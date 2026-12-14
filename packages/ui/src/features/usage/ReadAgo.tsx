import { useCallback } from 'react'
import { formatAgo } from '@cc/core'
import { MINUTE, nextAgeTick } from '../../app/labelClock.js'
import { useLabelNow } from '../../app/useLabelNow.js'

export const OLD_READING_MS = 10 * MINUTE

export function readAgoLine(at: number, now: number): string | null {
  return now - at > OLD_READING_MS ? `Read ${formatAgo(at, now)}` : null
}

export function ReadAgo({ at, testId }: { at: number; testId: string }) {
  const next = useCallback((now: number) => nextAgeTick(at, now), [at])
  const line = readAgoLine(at, useLabelNow(next))
  if (!line) return null
  return (
    <span className="readout block text-ink-faint" data-testid={testId}>
      {line}
    </span>
  )
}
