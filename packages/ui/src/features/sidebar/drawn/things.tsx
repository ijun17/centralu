import { createContext, useContext, useMemo } from 'react'
import { appKeyOf, isAway, sessionLook, type SessionSummary } from '@cc/core'
import type { ProjectInfo } from '@cc/protocol/client'
import type { LayoutFlag, LayoutThing } from '@cc/protocol/sidebar-layout'
import { appGroupKey, childrenGroupKey } from '../../../store/foldGroups.js'
import type { ExternalCatalogApp } from '../../../store/app-catalog.js'
import { blockProjectOf, projectLabelOf } from '../../../store/names.js'
import { rootAppOf, useStore } from '../../../store/store.js'
import { APP_MIME, PROJECT_MIME, SESSION_MIME, moveTo, ownOrder, projectItemMime, siblingsMime } from '../reorder.js'
import { MAX_LEVEL } from '../layout.js'
import { lookLabel } from '../fold.js'
import { inSentence, stateLabel, whyStopped } from '../../../components/primitives.jsx'
import { opensRootApp } from '../apps/appBlocked.js'
import { focusedApp, hides, onScreenSession, projectFlag, projectOnScreen, projectSelected } from './onScreen.js'
import { sidebarLists, useLists, type Around } from './lists.js'

type Common = {
  key: string
  name: string
  spoken: string
  selected: boolean
  onScreen: boolean
  folded: boolean
  holds: number
  setFolded: (folded: boolean) => void
  open: () => void
  drag: (data: DataTransfer) => void
  drop: { mime: string; take: (draggedId: string, before: boolean) => void } | null
}
export type DrawnProject = Common & { kind: 'project'; project: ProjectInfo; rootApp: ExternalCatalogApp | undefined; away: boolean; isPlaces: boolean }
export type DrawnSession = Common & { kind: 'session'; session: SessionSummary; level: number }
export type DrawnMiniapp = Common & { kind: 'miniapp'; app: ExternalCatalogApp }
export type DrawnThing = DrawnProject | DrawnSession | DrawnMiniapp

export const foldWords = (thing: DrawnThing): string => `${thing.folded ? 'Expand' : 'Collapse'} ${thing.name}`

function standing(session: SessionSummary): string {
  const look = sessionLook(session)
  return look === 'stopped' ? inSentence(whyStopped(session) ?? stateLabel(session.state)) : lookLabel(look)
}

export type Place = Around & { thing: DrawnThing | null; children: React.ReactNode }
export const PlaceContext = createContext<Place>({ projectId: null, appKey: null, thing: null, children: null })
export const usePlace = (): Place => useContext(PlaceContext)

export function useProject(projectId: string): DrawnProject | null {
  const project = useStore((s) => blockProjectOf(s.projects, projectId))
  const isPlaces = useStore((s) => !s.projects[projectId])
  const folded = useStore((s) => s.foldedProjects.includes(projectId))
  const selected = useStore((s) => projectSelected(s, projectId))
  const onScreen = useStore((s) => projectOnScreen(s, projectId))
  const rootId = useStore((s) => rootAppOf(s, projectId)?.appId)
  const rootApp = useLists((l) => (rootId === undefined ? undefined : l.appByKey.get(appKeyOf(projectId, rootId))))
  const away = useStore((s) => isAway(project, s.machines))
  const holds = useLists((l) => l.ofProject.get(projectId)?.length ?? 0)
  return useMemo(() => {
    if (!project) return null
    const act = useStore.getState()
    return {
      kind: 'project',
      key: `project:${projectId}`,
      name: project.name,
      spoken: rootApp ? opensRootApp(project.name, rootApp) : project.name,
      project,
      rootApp,
      away,
      isPlaces,
      selected,
      onScreen,
      folded,
      holds,
      setFolded: (next) => {
        if (next !== folded) act.toggleProjectFold(projectId)
      },
      open: () => {
        if (isPlaces) act.toggleProjectFold(projectId)
        else if (rootApp) act.openApp(projectId, rootApp.appId)
        else act.focusProject(projectId)
      },
      drag: (data) => {
        data.setData(PROJECT_MIME, projectId)
        if (!rootApp) return
        data.setData(APP_MIME, appKeyOf(projectId, rootApp.appId))
        data.setData(projectItemMime(projectId), projectId)
      },
      drop: isPlaces ? null : { mime: PROJECT_MIME, take: (dragged, before) => void act.reorderProjects(moveTo(Object.keys(useStore.getState().projects), dragged, projectId, before)) },
    }
  }, [project, isPlaces, folded, selected, onScreen, rootApp, away, holds, projectId])
}

function takeSession(projectId: string, parentId: string | null, id: string, dragged: string, before: boolean): void {
  const s = useStore.getState()
  const lists = sidebarLists(s)
  const siblings = parentId ? lists.children.get(parentId) : lists.roots.get(projectId)
  if (!siblings?.includes(dragged)) return
  const order = ownOrder(lists.ofProject.get(projectId) ?? [], projectId, dragged, id, before)
  if (order) void s.reorderSessions(projectId, order)
}

export function useSession(id: string, level: number, ownOrderOf: string | null): DrawnSession | null {
  const session = useStore((s) => s.sessions[id])
  const groupKey = childrenGroupKey(id)
  const folded = useStore((s) => s.prefs.foldedGroups.includes(groupKey))
  const holds = useLists((l) => l.children.get(id)?.length ?? 0)
  const parentId = useLists((l) => l.parentOf.get(id) ?? null)
  const onScreen = useStore((s) => onScreenSession(s) === id)
  const selected = useStore((s) => onScreen || (folded && hides(sidebarLists(s), id, onScreenSession(s))))
  return useMemo(() => {
    if (!session) return null
    const act = useStore.getState()
    return {
      kind: 'session',
      key: `session:${id}`,
      name: session.name,
      spoken: `${session.name}, ${standing(session)}`,
      session,
      level: Math.min(level, MAX_LEVEL),
      selected,
      onScreen,
      folded: folded && holds > 0,
      holds,
      setFolded: (next) => act.setGroupsFolded([groupKey], next),
      open: () => act.focusSession(id),
      drag: (data) => {
        data.setData(SESSION_MIME, id)
        if (session.projectId) data.setData(projectItemMime(session.projectId), session.projectId)
        data.setData(siblingsMime(parentId), id)
      },
      drop: ownOrderOf ? { mime: siblingsMime(parentId), take: (dragged, before) => takeSession(ownOrderOf, parentId, id, dragged, before) } : null,
    }
  }, [session, id, level, selected, onScreen, folded, holds, groupKey, parentId, ownOrderOf])
}

export function useMiniapp(key: string): DrawnMiniapp | null {
  const app = useLists((l) => l.appByKey.get(key))
  const groupKey = appGroupKey(key)
  const folded = useStore((s) => s.prefs.foldedGroups.includes(groupKey))
  const holds = useLists((l) => l.roots.get(key)?.length ?? 0)
  const onScreen = useStore((s) => focusedApp(s) === key)
  const selected = useStore((s) => {
    const session = folded ? onScreenSession(s) : null
    const lists = sidebarLists(s)
    return onScreen || (session !== null && (lists.roots.get(key) ?? []).some((root) => root === session || hides(lists, root, session)))
  })
  return useMemo(() => {
    if (!app) return null
    const act = useStore.getState()
    return {
      kind: 'miniapp',
      key: `miniapp:${key}`,
      name: app.title,
      spoken: `${app.title}, ${app.status.label}`,
      app,
      selected,
      onScreen,
      folded: folded && holds > 0,
      holds,
      setFolded: (next) => act.setGroupsFolded([groupKey], next),
      open: () => act.openApp(app.projectId, app.appId),
      drag: (data) => {
        data.setData(APP_MIME, key)
        data.setData(projectItemMime(app.projectId), app.projectId)
      },
      drop: null,
    }
  }, [app, key, groupKey, folded, holds, selected, onScreen])
}

export function useNameOf(of: LayoutThing): string {
  const { thing, projectId, appKey } = usePlace()
  const own = thing?.kind === of ? thing.name : null
  const around = useStore((s) => {
    if (own !== null) return own
    if (of === 'miniapp') return sidebarLists(s).appByKey.get(appKey ?? '')?.title ?? ''
    return projectId ? (blockProjectOf(s.projects, projectId)?.name ?? '') : projectLabelOf(s.projects, null)
  })
  return around
}

export function useFlag(flag: LayoutFlag, of: LayoutThing): boolean {
  const { thing, projectId, appKey } = usePlace()
  const own = thing?.kind === of ? thing : null
  return useStore((s) => {
    if (own && flag !== 'away') return own[flag]
    if (of !== 'miniapp' || flag === 'away') return !!projectId && projectFlag(s, projectId, flag)
    return flag === 'folded' ? !!appKey && s.prefs.foldedGroups.includes(appGroupKey(appKey)) : focusedApp(s) === appKey
  })
}

export function useProposedHere(): boolean {
  const { thing, projectId } = usePlace()
  return useStore((s) => thing?.kind === 'project' && s.worktreeProposals.some((p) => p.projectId === projectId))
}

export function layoutFactsOf(thing: DrawnThing): Record<string, string | undefined> {
  const flags = { selected: thing.selected ? '' : undefined, folded: thing.folded ? '' : undefined }
  if (thing.kind === 'project') return { ...flags, away: thing.away ? '' : undefined }
  if (thing.kind === 'session') return { ...flags, look: sessionLook(thing.session), level: String(thing.level) }
  return flags
}
