import type { ReactNode } from 'react'
import { useHeld, usePresence } from '../../components/presence.js'
import { Badge } from '../../components/Badge.jsx'

export function InboxGroup({
  title,
  testId,
  count,
  shown,
  children,
}: {
  title: string
  testId: string
  count: number
  shown: boolean
  children: ReactNode
}) {
  const presence = usePresence(shown)
  const held = useHeld(count > 0 ? count : null) ?? count
  if (!presence.shown) return null
  return (
    <inbox-group
      name={title}
      count={held}
      data-testid={testId}
      className={`block ${presence.leaving ? 'cc-fade-out pointer-events-none' : 'cc-fade'}`}
    >
      <Badge as="h3" className="flex gap-1.5 px-4 pt-2">
        {title}
        <span className="readout">{held}</span>
      </Badge>
      <ul className="flex flex-col gap-0.5 p-1">{children}</ul>
    </inbox-group>
  )
}
