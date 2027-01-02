import type { ReactNode } from 'react'
import { bubbleLook } from './bubble.js'
import { Pill } from './Pill.jsx'

export type CardFacts = { kind?: string; action?: string; text?: string; from?: string | undefined }

export function WaitingCard({
  as: Card = 'approval-card',
  facts,
  pill = 'Awaiting approval',
  subtitle,
  subtitleTestId,
  testId,
  keys,
  children,
}: {
  as?: 'approval-card' | 'question-card' | 'request-card'
  facts?: CardFacts
  pill?: string | null
  subtitle: ReactNode
  subtitleTestId?: string
  testId?: string
  keys?: 'composer' | 'bare'
  children: ReactNode
}) {
  return (
    <Card
      {...facts}
      className={`block overflow-hidden [--edge-fade:var(--color-surface-raised)] rounded-bubble border ${bubbleLook('theirs', true)}`}
      data-testid={testId}
      data-keys={keys}
    >
      <card-header className="flex items-center gap-2 px-3 pt-3">
        {pill !== null && (
          <Pill size="label" edge="solid" tone="bright">
            {pill}
          </Pill>
        )}
        <span className="text-xs text-ink-faint" data-testid={subtitleTestId}>
          {subtitle}
        </span>
      </card-header>
      {children}
    </Card>
  )
}

export function WaitingFooter({ question = false, children }: { question?: boolean; children: ReactNode }) {
  return (
    <card-buttons
      className={
        question
          ? 'mt-3 flex items-center gap-2 border-t border-line px-3 py-2'
          : 'mt-3 flex items-center gap-1.5 border-t border-line px-3 py-2'
      }
    >
      {children}
    </card-buttons>
  )
}
