import type { ReactNode } from 'react'
import { bubbleLook } from './bubble.js'
import { Pill } from './Pill.jsx'

export function WaitingCard({
  pill = 'Awaiting approval',
  subtitle,
  subtitleTestId,
  testId,
  kind,
  keys,
  children,
}: {
  pill?: string | null
  subtitle: ReactNode
  subtitleTestId?: string
  testId?: string
  kind?: string
  keys?: 'composer' | 'bare'
  children: ReactNode
}) {
  return (
    <div
      className={`overflow-hidden [--edge-fade:var(--color-surface-raised)] rounded-bubble border ${bubbleLook('theirs', true)}`}
      data-testid={testId}
      data-kind={kind}
      data-keys={keys}
    >
      <div className="flex items-center gap-2 px-3 pt-3">
        {pill !== null && (
          <Pill size="label" edge="solid" tone="bright">
            {pill}
          </Pill>
        )}
        <span className="text-xs text-ink-faint" data-testid={subtitleTestId}>
          {subtitle}
        </span>
      </div>
      {children}
    </div>
  )
}

export function WaitingFooter({ question = false, children }: { question?: boolean; children: ReactNode }) {
  return (
    <div
      className={
        question
          ? 'mt-3 flex items-center gap-2 border-t border-line px-3 py-2'
          : 'mt-3 flex items-center gap-1.5 border-t border-line px-3 py-2'
      }
    >
      {children}
    </div>
  )
}
