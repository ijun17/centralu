import type { GridPanel } from '@cc/protocol/client'
import { appGridPanel, gridPanelKey, sessionGridPanel } from '@cc/core'
import { APP_MIME, SESSION_MIME, moveTo } from '../sidebar/reorder.js'

export function gridTakes(types: readonly string[]): boolean {
  return types.includes(SESSION_MIME) || types.includes(APP_MIME)
}

export function droppedGridPanel(
  read: (type: string) => string,
  sessions: ReadonlySet<string>,
  apps: ReadonlyMap<string, { projectId: string | null; appId: string; info?: { machine?: string | null } }>,
): GridPanel | null {
  const sessionId = read(SESSION_MIME)
  if (sessionId) return sessions.has(sessionId) ? sessionGridPanel(sessionId) : null
  const key = read(APP_MIME)
  const app = key ? apps.get(key) : undefined
  return app ? appGridPanel(app.projectId, app.appId, app.info?.machine) : null
}

export function droppedGridList(
  panels: readonly GridPanel[],
  panel: GridPanel,
  target: string | null,
  before: boolean,
): GridPanel[] {
  const key = gridPanelKey(panel)
  const all = new Map(panels.map((p) => [gridPanelKey(p), p] as const))
  const keys = [...all.keys()]
  const placed = keys.includes(key)
  if (!placed) all.set(key, panel)
  const withIt = placed ? keys : [...keys, key]
  const order = target ? moveTo(withIt, key, target, before) : withIt
  return order.map((k) => all.get(k)!)
}
