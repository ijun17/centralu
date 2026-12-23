import { useState } from 'react'
import { ChipPresence } from '../../../components/ChipPresence.jsx'
import { Tooltip, stateLabel } from '../../../components/primitives.jsx'
import { FOLD_LOOKS, type FoldCount } from '../fold.js'
import { BackgroundDot } from './ToolMark.jsx'

export function FoldSummary({ name, counts }: { name: string; counts: FoldCount[] }) {
  const label = counts.map((c) => `${c.count} ${foldLabel(c.look)}`).join(' · ')
  return (
    <span className="-my-1 ml-auto flex shrink-0 self-center">
      <Tooltip content={label} testId={`fold-summary-tip-${name}`} align="right">
        <span className="flex items-center gap-1" aria-label={label} data-testid={`fold-summary-${name}`}>
          {FOLD_LOOKS.map((look) => (
            <LookCount key={look} look={look} count={counts.find((c) => c.look === look)?.count ?? 0} />
          ))}
        </span>
      </Tooltip>
    </span>
  )
}

const FOLD_STATE = { waiting: 'waiting_approval', stopped: 'error', working: 'working', paused: 'background' } as const

const foldLabel = (look: FoldCount['look']): string => (look === 'paused' ? 'waiting on background work' : stateLabel(FOLD_STATE[look]).toLowerCase())

function LookCount({ look, count }: FoldCount) {
  const [held, setHeld] = useState(count)
  if (count > 0 && held !== count) setHeld(count)
  return (
    <ChipPresence shown={count > 0}>
      {(leaving) => (
        <span className="cc-mark relative shrink-0 rounded-md" data-look={look} data-state={FOLD_STATE[look]} data-leaving={leaving || undefined}>
          <span className="readout cc-chip flex h-[14px] min-w-[14px] items-center justify-center rounded-sm border border-line-strong px-[3px] text-2xs font-semibold leading-none text-ink">
            {held}
          </span>
          {look === 'paused' && <BackgroundDot testId="fold-summary-background-dot" />}
        </span>
      )}
    </ChipPresence>
  )
}
