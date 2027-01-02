import { useId, type ReactNode } from 'react'
import { ChevronIcon } from './icons.jsx'
import { Fold } from './Fold.jsx'
import { Pill } from './Pill.jsx'
import { factText } from '../page/facts.js'

const Rule = () => <span className="h-px flex-1 bg-line" />
const PROSE = 'max-w-[34rem]'

export function MarkLine({
  kind,
  text,
  icon,
  failed,
  children,
  folded,
  open = false,
  onToggle,
  ...data
}: {
  kind: string
  text: string
  icon: ReactNode
  failed?: boolean
  children: ReactNode
  folded?: ReactNode
  open?: boolean
  onToggle?: () => void
} & Record<`data-${string}`, string>) {
  const id = useId()
  const words = (
    <>
      {folded && <ChevronIcon open={open} size={10} />}
      {icon}
      <span className="min-w-0">{children}</span>
    </>
  )
  return (
    <event-line kind={kind} text={factText(text)} className="block py-1" data-testid="msg-mark" {...data}>
      <div className="flex items-center gap-2">
        <Rule />
        {failed ? (
          <span className={`${PROSE} inline-flex min-w-0 items-center gap-1.5 break-words rounded-field border border-dashed border-line-strong px-2.5 py-0.5 text-2xs text-ink-muted`}>
            {words}
          </span>
        ) : (
          <Pill
            size="line"
            tone="faint"
            className={PROSE}
            {...(folded ? { onClick: onToggle, 'aria-expanded': open, 'aria-controls': id, 'data-testid': 'mark-toggle' } : {})}
          >
            {words}
          </Pill>
        )}
        <Rule />
      </div>
      {folded && (
        <Fold open={open} testId="mark-folded">
          <div id={id}>{folded}</div>
        </Fold>
      )}
    </event-line>
  )
}
