import { appPanelId, arrangePanels, sessionPanelId, withPanel, withOrder, type ProjectArrangement } from '@cc/core'
import { APP_MIME, PANEL_MIME, SESSION_MIME, moveTo, projectItemMime } from '../sidebar/reorder.js'

export type DragVerdict = 'panel' | 'add' | 'refuse' | 'ignore'

export function dragVerdict(types: readonly string[], projectId: string): DragVerdict {
  if (types.includes(PANEL_MIME)) return 'panel'
  if (!types.includes(SESSION_MIME) && !types.includes(APP_MIME)) return 'ignore'
  return types.includes(projectItemMime(projectId)) ? 'add' : 'refuse'
}

export function droppedPanelId(
  read: (type: string) => string,
  sessions: readonly { id: string }[],
  apps: readonly { key: string; appId: string }[],
): string | null {
  const sessionId = read(SESSION_MIME)
  if (sessionId) return sessions.some((s) => s.id === sessionId) ? sessionPanelId(sessionId) : null
  const key = read(APP_MIME)
  const app = key ? apps.find((a) => a.key === key) : undefined
  return app ? appPanelId(app.appId) : null
}

export function droppedArrangement(
  present: readonly string[],
  saved: ProjectArrangement | undefined,
  id: string,
  target: string | null,
  before: boolean,
): ProjectArrangement | null {
  if (!present.includes(id)) return null
  const visible = arrangePanels(present, saved)
  if (visible.includes(id)) {
    if (!target) return null
    const order = moveTo(visible, id, target, before)
    return order.every((x, i) => x === visible[i]) ? null : withOrder(present, saved, order)
  }
  const shown = withPanel(present, saved, id, true)
  return target ? withOrder(present, shown, moveTo(arrangePanels(present, shown), id, target, before)) : shown
}
