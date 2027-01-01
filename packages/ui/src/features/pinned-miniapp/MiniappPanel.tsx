import { useLayoutEffect, useRef, type DragEvent } from 'react'
import type { GridSpan } from '@cc/protocol/client'
import type { GridSpanSource } from '@cc/core'
import type { ExternalCatalogApp } from '../../store/app-catalog.js'
import { SpanButton } from '../../components/SpanPicker.jsx'
import { MiniappIcon } from '../../components/MiniappIcon.jsx'
import { CloseIcon } from '../../components/icons.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { registerSlot } from './slots.js'
import { DragShield } from './dragShield.jsx'
import { Button } from '../../components/Button.jsx'

const FROM_WORDS: Record<Exclude<GridSpanSource, 'placement'>, string> = {
  setting: 'from Settings',
  app: 'as the mini app recommends',
  default: 'one cell',
}

export type PanelSpan = {
  asked: GridSpan
  from: GridSpanSource
  shown: GridSpan
  clamped: boolean
  room: GridSpan
  fallback: { span: GridSpan; from: GridSpanSource }
  onPick: (span: GridSpan | null) => void
  testId: string
}
export function MiniappPanel({
  app,
  appId,
  viewKey,
  dragged,
  onDragStart,
  onOpen,
  remove,
  slotTestId,
  openTestId,
  span,
}: {
  app: ExternalCatalogApp | undefined
  appId: string
  viewKey: string
  dragged: boolean
  onDragStart: (e: DragEvent<HTMLElement>) => void
  onOpen: () => void
  remove: { label: string; testId: string; onClick: () => void }
  slotTestId: string
  openTestId: string
  span?: PanelSpan
}) {
  const slot = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = slot.current
    if (!el) return
    return registerSlot(viewKey, el)
  }, [viewKey])
  const title = app?.title ?? appId
  return (
    <>
      <div
        className="flex h-header shrink-0 cursor-grab items-center gap-2 border-b border-line-chrome px-4 active:cursor-grabbing"
        draggable
        onDragStart={onDragStart}
        data-testid="pane-header"
      >
        <span className="text-ink-muted">
          <MiniappIcon miniapp={app?.info} />
        </span>
        <span
          className="truncate text-md font-medium tracking-tight text-ink"
          data-testid="app-panel-title"
        >
          {title}
        </span>
        {app?.status.label && (
          <span className="shrink-0 text-2xs text-ink-faint" data-testid="app-panel-status">
            {app.status.label}
          </span>
        )}
        {span && (
          <span className="ml-auto flex shrink-0 items-center">
            <SpanButton
              value={span.asked}
              chosen={span.from === 'placement'}
              fallback={{
                span: span.fallback.span,
                label: FROM_WORDS[span.fallback.from === 'placement' ? 'default' : span.fallback.from],
              }}
              room={span.room}
              clamped={span.clamped}
              shown={span.shown}
              onPick={span.onPick}
              testId={span.testId}
              title="Panel size in grid cells"
            />
          </span>
        )}
        <Button variant="ghost" size="sm" className={`${span ? '' : 'ml-auto '}shrink-0`}
          onClick={onOpen}
          title="Open this mini app on its own, with its runs, secrets and versions"
          data-testid={openTestId}
        >
          Open
        </Button>
        <IconButton label={remove.label} onClick={remove.onClick} testId={remove.testId} align="right">
          <CloseIcon size={14} />
        </IconButton>
      </div>
      <div
        ref={slot}
        className="min-h-0 flex-1 outline-none"
        tabIndex={0}
        aria-label={`${title} view`}
        data-testid={slotTestId}
      />
      <DragShield viewKey={viewKey} dimmed={dragged} />
    </>
  )
}
