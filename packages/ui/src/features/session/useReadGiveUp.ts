import { useEffect, useState } from 'react'

const GIVE_UP_MS = 10_000

export function useReadGiveUp(reading: boolean, sessionId: string): boolean {
  const [gaveUpOn, setGaveUpOn] = useState<string | null>(null)
  useEffect(() => {
    setGaveUpOn(null)
    if (!reading) return
    const t = setTimeout(() => setGaveUpOn(sessionId), GIVE_UP_MS)
    return () => clearTimeout(t)
  }, [reading, sessionId])
  return reading && gaveUpOn === sessionId
}
