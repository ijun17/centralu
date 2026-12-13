import { useEffect, useLayoutEffect, useMemo, useRef, type DragEvent } from 'react'
import type { GridPanel, GridSpan } from '@cc/protocol/client'
import {
  ONE_CELL,
  appKeyOf,
  arrangeGrid,
  explainGridSpan,
  gridPanelKey,
  gridSpanRoom,
  isUnread,
  packGrid,
  parseAppKey,
  spanClamped,
  visibleGridPanels,
  windowSpanRoom,
  type GridSpanSource,
} from '@cc/core'
import { gridAppViewKey, useStore } from '../../store/store.js'
import { catalogByKey } from '../../store/app-catalog.js'
import { SessionPane } from '../session/SessionView.jsx'
import { CloseIcon } from '../../components/icons.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { lookOf } from '../session/look.js'
import { APP_MIME, SESSION_MIME, dropsLeft } from '../sidebar/reorder.js'
import { AppPanel } from '../pinned-app/AppPanel.jsx'
import { placeSlots } from '../pinned-app/slots.js'
import { GRID_GAP, wholePixelTracks } from './tracks.js'
import { panelClass, usePanelDrag } from './panelCards.js'
import { useRealSize } from './real-size.js'
import { droppedGridList, droppedGridPanel, gridTakes } from './drop.js'

export const emptyBoardWords = (whose: string) => ({
  title: `Drag ${whose}sessions and apps here from the sidebar`,
  hint: 'They keep running — this is another way to look at them',
})

export function GridView() {
  const panels = useStore((s) => s.gridPanels)
  const sessions = useStore((s) => s.sessions)
  const externalApps = useStore((s) => s.externalApps)
  const appsByKey = useMemo(() => catalogByKey(externalApps), [externalApps])
  const ensureGridAppView = useStore((s) => s.ensureGridAppView)
  const openApp = useStore((s) => s.openApp)
  const focusedSessionId = useStore((s) => s.focusedSessionId)
  const focusSession = useStore((s) => s.focusSession)
  const setGridPanels = useStore((s) => s.setGridPanels)
  const setGridPanelSpan = useStore((s) => s.setGridPanelSpan)
  const appSpans = useStore((s) => s.appSpans)
  const ref = useRef<HTMLDivElement>(null)
  const { width, height } = useRealSize(ref)
  const { place, snapshotScroll, liftPanel, dragging, setDragging, previewOf, dropMark, aim, clearDrag, endDrag } =
    usePanelDrag()

  const known = new Set(Object.keys(sessions))
  const shown = visibleGridPanels(panels, known, new Set(appsByKey.keys()))
  const byKey = new Map(shown.map((p) => [gridPanelKey(p), p] as const))
  const visible = shown.map(gridPanelKey)
  const askedOf = (id: string): { span: GridSpan; from: GridSpanSource } => {
    const p = byKey.get(id)
    if (!p || p.kind === 'session') return { span: ONE_CELL, from: 'default' }
    const key = appKeyOf(p.projectId, p.appId, p.machine)
    return explainGridSpan(p.span, appSpans[key], appsByKey.get(key)?.info.span)
  }
  const arranged = arrangeGrid(
    visible.map((id) => askedOf(id).span),
    width,
    height,
  )
  const cols = arranged.cols
  const room = windowSpanRoom(width, height)

  const preview = previewOf(visible)
  const order = preview ?? visible
  const laid = preview ? packGrid(order.map((id) => askedOf(id).span), cols, gridSpanRoom(cols, height)) : arranged
  const rows = laid.rows
  const cellOf = new Map(laid.cells.map((cell, i) => [order[i], cell]))

  const appKeys = shown.flatMap((p) => (p.kind === 'app' ? [appKeyOf(p.projectId, p.appId, p.machine)] : [])).join('\n')
  useEffect(() => {
    for (const key of appKeys ? appKeys.split('\n') : []) {
      const app = parseAppKey(key)
      if (app) ensureGridAppView(app.projectId, app.appId, app.machine)
    }
  }, [appKeys, ensureGridAppView])

  useLayoutEffect(() => placeSlots())

  const dropped = (e: DragEvent<HTMLElement>): GridPanel | null =>
    droppedGridPanel((type) => e.dataTransfer.getData(type), known, appsByKey)

  const dropPanel = (panel: GridPanel, targetId: string | null, before: boolean) => {
    void setGridPanels(droppedGridList(panels, panel, targetId, before))
  }

  const commitPreview = (order: string[]) => void setGridPanels(order.map((k) => byKey.get(k)!))

  const startDrag = (id: string, e: DragEvent<HTMLElement>) => {
    const p = byKey.get(id)
    if (!p) return
    if (p.kind === 'session') e.dataTransfer.setData(SESSION_MIME, p.sessionId)
    else e.dataTransfer.setData(APP_MIME, appKeyOf(p.projectId, p.appId, p.machine))
    e.dataTransfer.effectAllowed = 'move'
    liftPanel(id, e)
    setDragging(id)
  }

  const removePanel = (id: string) => void setGridPanels(panels.filter((p) => gridPanelKey(p) !== id))

  return (
    <section
      ref={ref}
      className="cc-grid flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-deck p-2"
      data-testid="grid"
      onDragOver={(e) => {
        if (gridTakes(e.dataTransfer.types)) e.preventDefault()
      }}
      onDrop={(e) => {
        const panel = dropped(e)
        if (!panel) return
        e.preventDefault()
        snapshotScroll()
        if (gridPanelKey(panel) === dragging && preview) {
          commitPreview(preview)
        } else {
          dropPanel(panel, null, false)
        }
        clearDrag()
      }}
    >
      {visible.length === 0 ? (
        <EmptyState
          form="pane"
          className="flex-1"
          testId="grid-empty"
          {...emptyBoardWords('')}
        />
      ) : (
        <div
          className="grid min-h-0 flex-1"
          style={{
            gap: GRID_GAP,
            gridTemplateColumns: wholePixelTracks(cols),
            gridTemplateRows: wholePixelTracks(rows),
          }}
        >
          {visible.map((id) => {
            const panel = byKey.get(id)!
            const session = panel.kind === 'session' ? sessions[id] : undefined
            const look = session ? lookOf({ ...session, openQuestions: session.pendingQuestions.length, unread: isUnread(session) }) : 'idle'
            const cell = cellOf.get(id)
            if (!cell) return null
            const asked = askedOf(id)
            return (
              <div
                key={id}
                ref={place(id)}
                className={panelClass(dragging === id)}
                data-look={look}
                style={{
                  gridColumn: `${cell.col + 1} / span ${cell.cols}`,
                  gridRow: `${cell.row + 1} / span ${cell.rows}`,
                }}
                data-span={`${cell.cols}x${cell.rows}`}
                data-focused={(panel.kind === 'session' && focusedSessionId === id) || undefined}
                data-testid={`grid-panel-${id}`}
                onFocusCapture={() => {
                  if (panel.kind === 'session' && focusedSessionId !== id)
                    focusSession(id, { preferGrid: true, reveal: false })
                }}
                data-drop={dropMark(id)}
                onDragOver={(e) => {
                  if (!gridTakes(e.dataTransfer.types)) return
                  e.preventDefault()
                  e.stopPropagation()
                  aim(id, e)
                }}
                onDragEnd={endDrag}
                onDrop={(e) => {
                  const dragged = dropped(e)
                  snapshotScroll()
                  clearDrag()
                  if (!dragged) return
                  e.preventDefault()
                  e.stopPropagation()
                  if (gridPanelKey(dragged) === dragging && preview) return commitPreview(preview)
                  const r = e.currentTarget.getBoundingClientRect()
                  dropPanel(dragged, id, dropsLeft(r, e.clientX))
                }}
              >
                {panel.kind === 'app' ? (
                  <AppPanel
                    app={appsByKey.get(appKeyOf(panel.projectId, panel.appId, panel.machine))}
                    appId={panel.appId}
                    viewKey={gridAppViewKey(panel.projectId, panel.appId, panel.machine)}
                    dragged={dragging === id}
                    onDragStart={(e) => startDrag(id, e)}
                    onOpen={() => openApp(panel.projectId, panel.appId, { machine: panel.machine })}
                    remove={{
                      label: 'Remove from the grid (closes this view)',
                      testId: `grid-remove-${id}`,
                      onClick: () => removePanel(id),
                    }}
                    slotTestId={`grid-slot-${id}`}
                    openTestId={`grid-open-app-${id}`}
                    span={{
                      asked: asked.span,
                      from: asked.from,
                      shown: { cols: cell.cols, rows: cell.rows },
                      clamped: spanClamped(asked.span, cell, { cols, rows }, room),
                      room,
                      fallback: explainGridSpan(
                        undefined,
                        appSpans[appKeyOf(panel.projectId, panel.appId, panel.machine)],
                        appsByKey.get(appKeyOf(panel.projectId, panel.appId, panel.machine))?.info.span,
                      ),
                      onPick: (next) => void setGridPanelSpan(id, next),
                      testId: `grid-span-${id}`,
                    }}
                  />
                ) : (
                  <SessionPane
                    sessionId={id}
                    foldWhenShort
                    headerDrag={(e) => startDrag(id, e)}
                    headerExtra={
                      <IconButton
                        label="Remove from the grid (the session keeps running)"
                        onClick={() => removePanel(id)}
                        testId={`grid-remove-${id}`}
                        align="right"
                      >
                        <CloseIcon size={14} />
                      </IconButton>
                    }
                  />
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
