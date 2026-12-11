import { useEffect, useState } from 'react'

/** How long a placeholder waits for a session's history before it gives way to what the screen shows without it */
const GIVE_UP_MS = 10_000

/**
 * True once `reading` has lasted GIVE_UP_MS for this session: a read that keeps failing leaves the placeholder saying it is
 * still on its way, so it gives up and says what is true instead. Starts again for another session or a new read.
 */
export function useReadGiveUp(reading: boolean, sessionId: string): boolean {
  // Kept with the session it gave up on, so another session's first frame is not shown as given up
  const [gaveUpOn, setGaveUpOn] = useState<string | null>(null)
  useEffect(() => {
    setGaveUpOn(null)
    if (!reading) return
    const t = setTimeout(() => setGaveUpOn(sessionId), GIVE_UP_MS)
    return () => clearTimeout(t)
  }, [reading, sessionId])
  return reading && gaveUpOn === sessionId
}
