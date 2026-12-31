import type { NamedMark, Why } from '@cc/core'
import { ChipPresence } from '../../components/ChipPresence.jsx'
import { Pill } from '../../components/Pill.jsx'
import { useHeld } from '../../components/presence.js'
import { Tooltip } from '../../components/primitives.jsx'

const whyText = (why: Why): string => [why.title, why.more].filter(Boolean).join(' ')

export function WhyMark({ why, testId }: { why: Why | NamedMark | null; testId?: string }) {
  const held = useHeld(why)
  const named = held && 'label' in held ? held : null
  return (
    <ChipPresence shown={why !== null}>
      {() =>
        held && (
          <Tooltip
            className="mx-0.5 shrink-0 align-middle"
            content={
              <>
                <span className="block text-ink wrap-anywhere">{held.title}</span>
                {held.more && <span className="mt-1 block wrap-anywhere">{held.more}</span>}
              </>
            }
          >
            <Pill size="label" tone={named && !named.quiet ? 'ink' : 'muted'} role="note" tabIndex={0} aria-description={whyText(held)} data-testid={testId}>
              {named?.label ?? 'Details'}
            </Pill>
          </Tooltip>
        )
      }
    </ChipPresence>
  )
}
