import { useEffect, useLayoutEffect, useMemo, useRef, type DragEvent } from 'react'
import { appKeyOf, appPanelId, arrangePanels, columnsFor, parsePanelId, rowsFor, sessionLook, sessionPanelId, withOrder, withPanel } from '@cc/core'
import { pathText } from '../../app/format.js'
import { useStore } from '../../store/store.js'
import { useSessionsOf } from '../../store/selectors.js'
import { useProjectApps } from '../../store/app-catalog.js'
import { SessionPane } from '../session/SessionView.jsx'
import { CloseIcon, PlusIcon } from '../../components/icons.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { Button } from '../../components/Button.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { DragRegion } from '../../components/DragRegion.jsx'
import { PANEL_MIME, SESSION_MIME, dropsLeft, moveTo as reorderIds } from '../../app/reorder.js'
import { GRID_GAP, wholePixelTracks } from '../grid/tracks.js'
import { panelClass, usePanelDrag } from '../grid/panelCards.js'
import { useRealSize } from '../grid/real-size.js'
import { placeSlots } from '../pinned-miniapp/slots.js'
import { MiniappPanel } from '../pinned-miniapp/MiniappPanel.jsx'
import { dragVerdict, droppedArrangement, droppedPanelId } from './drop.js'
import { emptyBoardWords } from '../grid/GridView.jsx'

export function ProjectView({ projectId }: { projectId: string }) {
  const project = useStore((s) => s.projects[projectId])
  const sessions = useSessionsOf(projectId)
  const apps = useProjectApps(projectId)
  const saved = useStore((s) => s.projectPanels[projectId])
  const arrange = useStore((s) => s.arrangeProject)
  const ensurePinned = useStore((s) => s.ensurePinnedView)
  const dismissPinned = useStore((s) => s.dismissPinnedView)
  const openNewSession = useStore((s) => s.openNewSession)
  const openApp = useStore((s) => s.openApp)
  const ref = useRef<HTMLDivElement>(null)
  const { width, height } = useRealSize(ref)
  const { place, snapshotScroll, liftPanel, dragging, setDragging, previewOf, dropMark, aim, clearOver, clearDrag, endDrag } =
    usePanelDrag()

  const present = useMemo(
    () => [...sessions.map((s) => sessionPanelId(s.id)), ...apps.map((a) => appPanelId(a.appId))],
    [sessions, apps],
  )
  const visible = useMemo(() => arrangePanels(present, saved), [present, saved])
  const appsById = useMemo(() => new Map(apps.map((a) => [a.appId, a])), [apps])

  useLayoutEffect(() => placeSlots())

  const appKeys = visible.flatMap((id) => {
    const p = parsePanelId(id)
    return p?.kind === 'app' ? [p.id] : []
  })
  const appKeysKey = appKeys.join('\n')
  useEffect(() => {
    for (const appId of appKeysKey ? appKeysKey.split('\n') : []) ensurePinned(projectId, appId)
  }, [appKeysKey, projectId, ensurePinned])

  const cols = columnsFor(width, height, visible.length)
  const rows = rowsFor(visible.length, cols)
  const preview = previewOf(visible)
  const slotOf = new Map((preview ?? visible).map((id, i) => [id, i]))

  const remove = (id: string) => {
    snapshotScroll()
    const p = parsePanelId(id)
    if (p?.kind === 'app') void dismissPinned(appKeyOf(projectId, p.id))
    arrange(projectId, withPanel(present, saved, id, false))
  }
  const startDrag = (id: string, e: DragEvent<HTMLElement>) => {
    e.dataTransfer.setData(PANEL_MIME, id)
    const p = parsePanelId(id)
    if (p?.kind === 'session') e.dataTransfer.setData(SESSION_MIME, p.id)
    e.dataTransfer.effectAllowed = 'move'
    liftPanel(id, e)
    setDragging(id)
  }

  const takes = (e: DragEvent<HTMLElement>): boolean => {
    const verdict = dragVerdict(e.dataTransfer.types, projectId)
    if (verdict === 'add') e.dataTransfer.dropEffect = 'move'
    return verdict === 'add' || (verdict === 'panel' && !!dragging)
  }
  const dropRow = (e: DragEvent<HTMLElement>, target: string | null, before: boolean): boolean => {
    const id = droppedPanelId((type) => e.dataTransfer.getData(type), sessions, apps)
    if (!id) return false
    snapshotScroll()
    const next = droppedArrangement(present, saved, id, target, before)
    if (next) arrange(projectId, next)
    clearOver()
    return true
  }

  if (!project) return null

  return (
    <project-view
      project={project.name}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-floor"
      data-testid="project-view"
      onDragOver={(e) => {
        if (dragVerdict(e.dataTransfer.types, projectId) === 'refuse') e.dataTransfer.dropEffect = 'none'
      }}
    >
      <DragRegion as="project-header" className="flex min-h-header shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-line px-4 py-1">
        <project-title role="heading" aria-level={1} className="truncate text-md font-medium text-ink" data-testid="project-view-name">
          {project.name}
        </project-title>
        <project-path className="font-mono truncate text-xs text-ink-faint">{pathText(project.path)}</project-path>
      </DragRegion>
      <grid-view
        ref={ref}
        project={project.name}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-deck p-2"
        data-testid="project-grid"
        onDragOver={(e) => {
          if (takes(e)) e.preventDefault()
        }}
        onDrop={(e) => {
          if (e.dataTransfer.types.includes(PANEL_MIME)) {
            if (!dragging) return
            e.preventDefault()
            snapshotScroll()
            if (preview) arrange(projectId, withOrder(present, saved, preview))
            clearDrag()
            return
          }
          if (dropRow(e, null, false)) e.preventDefault()
        }}
      >
        {visible.length === 0 ? (
          <EmptyState
            form="pane"
            className="flex-1 gap-2"
            testId="project-empty"
            {...emptyBoardWords("this project's ")}
          >
            {sessions.length === 0 && (
              <Button
                className="flex items-center gap-1.5"
                onClick={() => openNewSession(projectId)}
                data-testid="project-empty-new-session"
              >
                <PlusIcon size={12} /> New session
              </Button>
            )}
          </EmptyState>
        ) : (
          <div
            className="grid min-h-0 flex-1"
            style={{ gap: GRID_GAP, gridTemplateColumns: wholePixelTracks(cols), gridTemplateRows: wholePixelTracks(rows) }}
          >
            {visible.map((id) => {
              const p = parsePanelId(id)
              const sessionId = p?.kind === 'session' ? p.id : null
              const session = sessionId ? sessions.find((s) => s.id === sessionId) : undefined
              return (
                <grid-cell
                  key={id}
                  session={session?.id}
                  state={session && sessionLook(session)}
                  ref={place(id)}
                  className={panelClass(dragging === id)}
                  style={{ order: slotOf.get(id) }}
                  data-testid={`project-panel-${id}`}
                  data-drop={dropMark(id)}
                  onDragOver={(e) => {
                    if (!takes(e)) return
                    e.preventDefault()
                    e.stopPropagation()
                    aim(id, e)
                  }}
                  onDragEnd={endDrag}
                  onDrop={(e) => {
                    if (!e.dataTransfer.types.includes(PANEL_MIME)) {
                      const r = e.currentTarget.getBoundingClientRect()
                      if (!dropRow(e, id, dropsLeft(r, e.clientX))) return
                      e.preventDefault()
                      e.stopPropagation()
                      return
                    }
                    if (!dragging) return
                    e.preventDefault()
                    e.stopPropagation()
                    snapshotScroll()
                    const r = e.currentTarget.getBoundingClientRect()
                    const before = dropsLeft(r, e.clientX)
                    const next = preview ?? (dragging === id ? null : reorderIds(visible, dragging, id, before))
                    if (next) arrange(projectId, withOrder(present, saved, next))
                    clearDrag()
                  }}
                >
                  {sessionId ? (
                    <SessionPane
                      sessionId={sessionId}
                      foldWhenShort
                      headerDrag={(e) => startDrag(id, e)}
                      headerExtra={
                        <IconButton
                          label="Remove from this screen (the session keeps running)"
                          onClick={() => remove(id)}
                          testId={`project-remove-${id}`}
                          align="right"
                        >
                          <CloseIcon size={14} />
                        </IconButton>
                      }
                    />
                  ) : p?.kind === 'app' ? (
                    <MiniappPanel
                      app={appsById.get(p.id)}
                      appId={p.id}
                      viewKey={appKeyOf(projectId, p.id)}
                      dragged={dragging === id}
                      onDragStart={(e) => startDrag(id, e)}
                      onOpen={() => openApp(projectId, p.id)}
                      remove={{ label: 'Remove from this screen (closes its view)', testId: `project-remove-${id}`, onClick: () => remove(id) }}
                      slotTestId={`project-slot-${p.id}`}
                      openTestId={`project-open-app-${p.id}`}
                    />
                  ) : null}
                </grid-cell>
              )
            })}
          </div>
        )}
      </grid-view>
    </project-view>
  )
}
