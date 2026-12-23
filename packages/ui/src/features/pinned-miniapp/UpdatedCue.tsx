import { useEffect, useState } from 'react'

const SHOWN_MS = 8_000
const FRESH_MS = 30_000

export function UpdatedCue({ at, testId }: { at: number; testId: string }) {
  const [shown, setShown] = useState(() => Date.now() - at < FRESH_MS)
  useEffect(() => {
    const t = setTimeout(() => setShown(false), SHOWN_MS)
    return () => clearTimeout(t)
  }, [at])
  if (!shown) return null
  return (
    <span className="readout shrink-0 text-2xs text-ink-faint" data-testid={testId} title="The mini app now runs new code, so this view was opened again">
      Updated
    </span>
  )
}
