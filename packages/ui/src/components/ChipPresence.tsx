import { useState, type ReactNode } from 'react'
import { usePresence } from './presence.js'

export function ChipPresence({ shown, children }: { shown: boolean; children: (leaving: boolean) => ReactNode }) {
  const presence = usePresence(shown)
  const [entering, setEntering] = useState(false)
  if (!presence.shown) {
    if (!entering) setEntering(true)
    return null
  }
  return (
    <span
      className={presence.leaving ? 'cc-chip-out pointer-events-none' : entering ? 'cc-chip-in' : 'contents'}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) setEntering(false)
      }}
    >
      {children(presence.leaving)}
    </span>
  )
}
