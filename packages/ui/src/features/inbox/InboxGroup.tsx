import type { ReactNode } from 'react'
import { useHeld, usePresence } from '../../components/presence.js'
import { Badge } from '../../components/Badge.jsx'

/**
 * One group of the Inbox's list (Q7): it comes and goes with the shared fade (docs/design-system.md §9), and its title keeps its
 * last count while its last card leaves, so it never reads 0. `shown`: it has a row, one leaving included; `count`: the rows that
 * still wait
 */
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
    <section
      data-testid={testId}
      className={presence.leaving ? 'cc-fade-out pointer-events-none' : 'cc-fade'}
    >
      <Badge as="h3" className="flex gap-1.5 px-4 pt-2">
        {title}
        <span className="readout">{held}</span>
      </Badge>
      <ul className="flex flex-col gap-0.5 p-1">{children}</ul>
    </section>
  )
}
