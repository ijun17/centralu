import { useEffect, useRef, useState } from 'react'

const COPIED_MS = 2000

export function useCopied(): { copied: boolean; copy: (text: string) => void } {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = (text: string) => {
    clearTimeout(timer.current)
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true)
        timer.current = setTimeout(() => setCopied(false), COPIED_MS)
      },
      () => setCopied(false),
    )
  }
  return { copied, copy }
}
