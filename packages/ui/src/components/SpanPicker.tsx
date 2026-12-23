import { useRef, useState } from 'react'
import { GRID_SPAN_MAX, type GridSpan } from '@cc/protocol/client'
import { Button } from './Button.jsx'
import { Popover } from './Popover.jsx'

const spanLabel = (s: GridSpan): string => `${s.cols}×${s.rows}`
const spanWords = (s: GridSpan): string => `${s.cols} × ${s.rows}`

export function SpanButton({
  value,
  chosen,
  fallback,
  room,
  clamped = false,
  shown,
  onPick,
  testId,
  title,
}: {
  value: GridSpan
  chosen: boolean
  fallback: { span: GridSpan; label: string }
  room?: GridSpan
  clamped?: boolean
  shown?: GridSpan
  onPick: (span: GridSpan | null) => void
  testId: string
  title: string
}) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  const hint = clamped && shown ? `This window fits ${spanWords(shown)}, so it stands at that until there is room` : null
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        draggable={false}
        onDragStart={(e) => e.preventDefault()}
        title={hint ? `${title}: ${spanWords(value)}. ${hint}` : `${title}: ${spanWords(value)}`}
        data-testid={testId}
        data-span={spanLabel(value)}
        data-chosen={chosen || undefined}
        data-clamped={clamped || undefined}
        className={`readout shrink-0 rounded-md border px-1.5 text-2xs transition-colors hover:border-line-strong hover:text-ink ${
          clamped ? 'border-dashed border-line-strong' : 'border-line'
        } ${chosen ? 'text-ink-muted' : 'text-ink-faint'}`}
      >
        {spanLabel(value)}
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={buttonRef} role="dialog" label={title} testId={`${testId}-picker`} className="w-max">
        <SpanChoice
          value={value}
          chosen={chosen}
          fallback={fallback}
          room={room}
          hint={hint}
          title={title}
          testId={testId}
          onPick={(s) => {
            setOpen(false)
            onPick(s)
          }}
        />
      </Popover>
    </>
  )
}

function SpanChoice({
  value,
  chosen,
  fallback,
  room,
  hint,
  title,
  testId,
  onPick,
}: {
  value: GridSpan
  chosen: boolean
  fallback: { span: GridSpan; label: string }
  room?: GridSpan
  hint: string | null
  title: string
  testId: string
  onPick: (span: GridSpan | null) => void
}) {
  const [hover, setHover] = useState<GridSpan | null>(null)
  const shownSpan = hover ?? value
  const past = (s: GridSpan) => !!room && (s.cols > room.cols || s.rows > room.rows)
  const sides = Array.from({ length: GRID_SPAN_MAX }, (_, i) => i + 1)
  return (
    <div className="p-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-xs text-ink-muted">{title}</span>
        <span className="readout text-2xs text-ink" data-testid={`${testId}-readout`}>
          {spanWords(shownSpan)}
        </span>
      </div>
      <div
        className="mt-2 grid gap-1"
        style={{ gridTemplateColumns: `repeat(${GRID_SPAN_MAX}, 1.25rem)` }}
        onMouseLeave={() => setHover(null)}
      >
        {sides.flatMap((rows) =>
          sides.map((cols) => {
            const s = { cols, rows }
            const lit = cols <= shownSpan.cols && rows <= shownSpan.rows
            return (
              <button
                key={`${cols}x${rows}`}
                type="button"
                aria-label={spanWords(s)}
                aria-pressed={cols === value.cols && rows === value.rows}
                onMouseEnter={() => setHover(s)}
                onFocus={() => setHover(s)}
                onClick={() => onPick(s)}
                data-testid={`${testId}-cell-${cols}x${rows}`}
                className={`size-5 rounded-sm border transition-colors ${past(s) ? 'border-dashed' : ''} ${
                  lit ? 'border-ink-muted bg-ink-muted/40' : 'border-line-strong bg-surface-floor hover:bg-surface-hover'
                }`}
              />
            )
          }),
        )}
      </div>
      {room && past(shownSpan) && (
        <p className="mt-2 max-w-48 text-2xs leading-body text-ink-faint" data-testid={`${testId}-room`}>
          This window fits up to {spanWords(room)}. A larger panel stands at that until there is room.
        </p>
      )}
      {hint && !past(shownSpan) && (
        <p className="mt-2 max-w-48 text-2xs leading-body text-ink-faint" data-testid={`${testId}-hint`}>
          {hint}.
        </p>
      )}
      <Button variant="ghost" size="sm" className="-mx-2 mt-2 text-left" disabled={!chosen} onClick={() => onPick(null)} data-testid={`${testId}-default`}>
        Use the default: {spanWords(fallback.span)}, {fallback.label}
      </Button>
    </div>
  )
}
