import { appKeyOf, isAway } from '@cc/core'
import type { LayoutFlag } from '@cc/protocol/sidebar-layout'
import { blockProjectOf } from '../../../store/names.js'
import { tintedProjectOf } from '../../../store/selectors.js'
import { rootAppOf, type AppState } from '../../../store/store.js'
import { sidebarLists, type SidebarLists } from './lists.js'

export const focusedApp = (s: AppState): string | null => (s.view === 'app' && s.focusedApp ? appKeyOf(s.focusedApp.projectId, s.focusedApp.appId) : null)
export const onScreenSession = (s: AppState): string | null => (s.view === 'focus' ? s.focusedSessionId : null)

export function hides(lists: SidebarLists, id: string, onScreen: string | null): boolean {
  let at = onScreen ? lists.parentOf.get(onScreen) : undefined
  while (at && at !== id) at = lists.parentOf.get(at)
  return at === id
}

export function projectOnScreen(s: AppState, projectId: string): boolean {
  const rootApp = rootAppOf(s, projectId)
  return rootApp ? focusedApp(s) === appKeyOf(projectId, rootApp.appId) : s.view === 'focus' && s.focusedProjectId === projectId && !s.focusedSessionId
}

export function projectSelected(s: AppState, projectId: string): boolean {
  if (tintedProjectOf(s) !== projectId) return false
  if (s.foldedProjects.includes(projectId)) return true
  const app = focusedApp(s)
  return app ? !sidebarLists(s).apps.get(projectId)?.includes(app) : onScreenSession(s) === null
}

export function projectFlag(s: AppState, projectId: string, flag: LayoutFlag): boolean {
  if (flag === 'away') return isAway(blockProjectOf(s.projects, projectId), s.machines)
  return flag === 'folded' ? s.foldedProjects.includes(projectId) : projectSelected(s, projectId)
}
