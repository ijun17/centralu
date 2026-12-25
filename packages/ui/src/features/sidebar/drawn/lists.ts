import { useStore, type AppState } from '../../../store/store.js'
import { buildCatalog, type AppCatalog, type ExternalCatalogApp } from '../../../store/app-catalog.js'
import { blockProjectIds, sidebarProjectIdOf } from '../../../store/names.js'
import { sessionLook, type SessionSummary } from '@cc/core'
import { isAssistantKind, type AgentLook } from '@cc/protocol/client'
import type { LayoutList } from '@cc/protocol/sidebar-layout'
import { groupProjectAppSessions, treeRows, type TreeRow } from '../tree.js'

type Source = Pick<AppState, 'sessions' | 'projects' | 'externalApps' | 'machines'>
type Ids = readonly string[]

export type SidebarLists = {
  projects: Ids
  byLook: ReadonlyMap<AgentLook, Ids>
  roots: ReadonlyMap<string, Ids>
  children: ReadonlyMap<string, Ids>
  parentOf: ReadonlyMap<string, string>
  apps: ReadonlyMap<string, Ids>
  appByKey: ReadonlyMap<string, ExternalCatalogApp>
  ofProject: ReadonlyMap<string, readonly SessionSummary[]>
  projectOf: ReadonlyMap<string, string>
  ofApp: ReadonlyMap<string, SessionSummary[]>
}

export const NONE: Ids = []

function kept<K>(before: ReadonlyMap<K, Ids> | undefined, now: Map<K, string[]>): ReadonlyMap<K, Ids> {
  return new Map([...now].map(([key, ids]) => [key, keptIds(before?.get(key), ids)]))
}

function keptIds(before: Ids | undefined, now: Ids): Ids {
  return before && before.length === now.length && before.every((id, i) => id === now[i]) ? before : now
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const held = map.get(key)
  if (held) held.push(value)
  else map.set(key, [value])
}

export function buildLists(s: Source, catalog: AppCatalog, before?: SidebarLists): SidebarLists {
  const projects = blockProjectIds(s.projects)
  const ofProject = new Map<string, SessionSummary[]>(projects.map((id) => [id, []]))
  const projectOf = new Map<string, string>()
  const alone: SessionSummary[] = []
  for (const session of Object.values(s.sessions)) {
    if (isAssistantKind(session.kind)) continue
    const projectId = session.projectId ? sidebarProjectIdOf(s.projects, session.projectId) : null
    const block = projectId ? ofProject.get(projectId) : undefined
    if (projectId && block) projectOf.set(session.id, projectId)
    ;(block ?? alone).push(session)
  }

  const roots = new Map<string, string[]>()
  const children = new Map<string, string[]>()
  const parentOf = new Map<string, string>()
  const apps = new Map<string, string[]>()
  const ofApp = new Map<string, SessionSummary[]>()
  const branch = (key: string, sessions: SessionSummary[]) => {
    const under = (rows: readonly TreeRow[]) => {
      for (const row of rows) {
        if (row.parentId) {
          parentOf.set(row.s.id, row.parentId)
          push(children, row.parentId, row.s.id)
        } else push(roots, key, row.s.id)
        under(row.below)
      }
    }
    under(treeRows(sessions, () => false))
  }
  for (const [projectId, sessions] of ofProject) {
    const listed = (catalog.byProject[projectId] ?? []).filter((app) => app.info.root !== true)
    const grouped = groupProjectAppSessions(sessions, listed.map((app) => app.appId), projectId)
    branch(projectId, grouped.project)
    apps.set(projectId, listed.map((app) => app.key))
    for (const app of listed) {
      const own = grouped.byApp.get(app.appId) ?? []
      ofApp.set(app.key, own)
      branch(app.key, own)
    }
  }

  const byLook = new Map<AgentLook, string[]>()
  for (const session of [...[...ofProject.values()].flat(), ...alone]) push(byLook, sessionLook(session), session.id)

  return {
    projects: keptIds(before?.projects, projects),
    byLook: kept(before?.byLook, byLook),
    roots: kept(before?.roots, roots),
    children: kept(before?.children, children),
    parentOf,
    apps: kept(before?.apps, apps),
    appByKey: new Map(catalog.external.map((app) => [app.key, app])),
    ofProject,
    projectOf,
    ofApp,
  }
}

let last: { source: Source; catalog: AppCatalog; lists: SidebarLists } | null = null

export function sidebarLists(s: Source): SidebarLists {
  const same = last?.source
  if (last && same && same.sessions === s.sessions && same.projects === s.projects && same.externalApps === s.externalApps && same.machines === s.machines) return last.lists
  const catalog = last && same?.externalApps === s.externalApps && same.machines === s.machines ? last.catalog : buildCatalog(s.externalApps, s.machines)
  const { sessions, projects, externalApps, machines } = s
  last = { source: { sessions, projects, externalApps, machines }, catalog, lists: buildLists(s, catalog, last?.lists) }
  return last.lists
}

export type Around = { projectId: string | null; appKey: string | null }

export function idsOf(lists: SidebarLists, list: LayoutList, around: Around): Ids {
  switch (list) {
    case 'projects':
      return lists.projects
    case 'project.sessions':
      return lists.roots.get(around.projectId ?? '') ?? NONE
    case 'project.miniapps':
      return lists.apps.get(around.projectId ?? '') ?? NONE
    case 'miniapp.sessions':
      return lists.roots.get(around.appKey ?? '') ?? NONE
    case 'sessions.waiting':
      return lists.byLook.get('waiting') ?? NONE
    case 'sessions.stopped':
      return lists.byLook.get('stopped') ?? NONE
    case 'sessions.working':
      return lists.byLook.get('working') ?? NONE
    case 'sessions.paused':
      return lists.byLook.get('paused') ?? NONE
    case 'sessions.finished':
      return lists.byLook.get('finished') ?? NONE
  }
}

export const useListed = (list: LayoutList, around: Around): Ids => useStore((s) => idsOf(sidebarLists(s), list, around))
export const useLists = <T,>(read: (lists: SidebarLists) => T): T => useStore((s) => read(sidebarLists(s)))
