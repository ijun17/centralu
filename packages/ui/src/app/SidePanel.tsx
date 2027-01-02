import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { DragRegion } from '../components/DragRegion.jsx'
import { IconButton } from '../components/IconButton.jsx'
import { ResizeHandle } from '../components/ResizeHandle.jsx'
import { ChevronIcon } from '../components/icons.jsx'
import { usePresence } from '../components/presence.js'
import { PANEL_MAX, PANEL_MIN, useStore } from '../store/store.js'
import { useShortcut } from './shortcut.js'
import { OVER_SLIDE, overToggles, useOver, type Over } from './useNarrow.js'
import { useTextZoom } from './textZoom.js'

const PANEL_FOLD_ICON = 16

const RAIL_W = 32

const WIDTH_MS = 200
const WIDTH_MOVES = 'transition-[width] duration-200 ease-out motion-reduce:transition-none'
const RAIL_MOVES = 'transition-[max-width] duration-200 ease-out motion-reduce:transition-none'

type PanelId = Exclude<Over, 'sidebar'>
const NAME: Record<PanelId, string> = { evidence: 'project', 'assistant-sessions': 'assistant' }

export function SidePanel({
  id,
  stands = true,
  open,
  width,
  defaultWidth,
  onWidth,
  leavesOver,
  header,
  children,
}: {
  id: PanelId
  stands?: boolean
  open: boolean
  width: number
  defaultWidth: number
  onWidth: (px: number) => void
  leavesOver: Parameters<typeof useOver>[2]
  header: ReactNode
  children: ReactNode
}) {
  const zoom = useTextZoom()
  const [resizing, setResizing] = useState(false)
  const overRef = useRef<HTMLElement>(null)
  const { narrow, over } = useOver(id, overRef, leavesOver)
  const [overOnce, setOverOnce] = useState(over)
  if (over && !overOnce) setOverOnce(true)
  const { shown } = usePresence(stands, WIDTH_MS)
  const shellRef = useRef<HTMLElement>(null)
  const [wide, setWide] = useState(stands)
  if (!stands && wide) setWide(false)
  useLayoutEffect(() => {
    if (!stands || wide) return
    void shellRef.current?.offsetWidth
    setWide(true)
  }, [stands, wide])
  if (!shown) return null
  const content = (
    <>
      <PanelHeader id={id}>{header}</PanelHeader>
      {children}
    </>
  )

  if (narrow) {
    return (
      <>
        <side-panel
          name={NAME[id]}
          role="complementary"
          ref={shellRef}
          inert={!stands}
          className={`relative flex h-full shrink-0 flex-col overflow-hidden border-line-chrome bg-surface-side ${RAIL_MOVES} ${wide ? 'border-l' : ''}`}
          style={{ width: RAIL_W, maxWidth: wide ? RAIL_W : 0 }}
          data-testid={`${id}-rail-shell`}
        >
          <CollapsedRail id={id} />
        </side-panel>
        <side-panel
          name={NAME[id]}
          role="complementary"
          ref={overRef}
          inert={!over}
          className={`absolute inset-y-0 right-0 z-30 flex flex-col overflow-hidden border-l border-line-chrome bg-surface-side ${OVER_SLIDE} ${
            over ? '' : 'translate-x-full opacity-0'
          }`}
          style={{ width: `min(${width}px, 100% - 48px)` }}
          data-testid={over ? `${id}-panel` : `${id}-over-closed`}
        >
          {overOnce && content}
        </side-panel>
      </>
    )
  }

  return (
    <side-panel
      name={NAME[id]}
      role="complementary"
      ref={shellRef}
      inert={!stands}
      className={`relative flex h-full min-w-0 shrink flex-col overflow-hidden border-line-chrome bg-surface-side ${resizing ? '' : WIDTH_MOVES} ${wide ? 'border-l' : ''}`}
      style={{ width: !wide ? 0 : open ? width : RAIL_W }}
      data-testid={open ? `${id}-panel` : `${id}-rail-shell`}
    >
      {open ? (
        <>
          <ResizeHandle
            side="left"
            min={PANEL_MIN / zoom}
            max={PANEL_MAX}
            onResize={onWidth}
            onReset={() => onWidth(defaultWidth)}
            onDraggingChange={setResizing}
            testId={`${id}-resize`}
          />
          {content}
        </>
      ) : (
        <CollapsedRail id={id} />
      )}
    </side-panel>
  )
}

function PanelHeader({ id, children }: { id: PanelId; children: ReactNode }) {
  const sc = useShortcut()
  return (
    <DragRegion className="flex h-header items-center gap-2 border-b border-line-chrome px-3">
      {children}
      <span className="ml-auto flex shrink-0">
        <IconButton label={`Collapse panel (${sc('mod', 'alt', 'B')})`} onClick={() => useStore.getState().togglePanel(false)} testId={`${id}-close`} align="right">
          <ChevronIcon open={false} size={PANEL_FOLD_ICON} />
        </IconButton>
      </span>
    </DragRegion>
  )
}

function CollapsedRail({ id }: { id: PanelId }) {
  const sc = useShortcut()
  return (
    <div className="flex h-full w-8 shrink-0 flex-col items-center" data-testid={`${id}-rail`}>
      <DragRegion className="flex h-header w-full shrink-0 items-center justify-center">
        <IconButton ref={overToggles[id]} label={`Expand panel (${sc('mod', 'alt', 'B')})`} onClick={() => useStore.getState().togglePanel(true)} testId={`${id}-open`} align="right">
          <span className="inline-flex rotate-180">
            <ChevronIcon open={false} size={PANEL_FOLD_ICON} />
          </span>
        </IconButton>
      </DragRegion>
    </div>
  )
}
