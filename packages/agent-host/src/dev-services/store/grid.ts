import type Database from 'better-sqlite3'
import type { GridPanel } from '@cc/protocol'
import { GridSpan, appKeyOf } from '@cc/protocol'

export const miniappPanelKey = (projectId: string | null, appId: string, machine?: string): string => `miniapp:${appKeyOf(projectId, appId, machine)}`

const userFolderPanelKey = (appId: string): string => `app:${appKeyOf(null, appId)}`

export class GridRecords {
  constructor(private readonly db: Database.Database) {}

  listGridView(): GridPanel[] {
    const rows = this.db
      .prepare<unknown[], {
      kind: string
      session_id: string | null
      project_id: string | null
      miniapp_id: string | null
      miniapp_machine: string | null
      span_cols: number | null
      span_rows: number | null
    }>(
        `SELECT g.kind, COALESCE(g.session_id, g.remote_session_id) AS session_id, g.project_id,
                COALESCE(g.miniapp_id, g.remote_miniapp_id) AS miniapp_id, g.miniapp_machine, g.span_cols, g.span_rows
           FROM grid_layout g
           LEFT JOIN sessions s ON g.kind = 'session' AND s.id = g.session_id
           LEFT JOIN projects p ON g.kind = 'app' AND p.id = g.project_id
          WHERE (g.kind = 'session' AND s.id IS NOT NULL AND s.deleted_at IS NULL)
             OR (g.kind = 'session' AND g.session_id IS NULL AND g.remote_session_id IS NOT NULL AND EXISTS (
                  SELECT 1 FROM machine_headers h
                   WHERE h.kind = 'session' AND h.machine_id || '.' || h.item_id = g.remote_session_id))
             OR (g.kind = 'app' AND g.miniapp_id IS NOT NULL AND (g.project_id IS NULL OR p.id IS NOT NULL))
             OR (g.kind = 'app' AND g.miniapp_id IS NULL AND g.remote_miniapp_id IS NOT NULL
                 AND EXISTS (SELECT 1 FROM linked_machines m WHERE m.id = g.miniapp_machine)
                 AND (g.project_id IS NULL OR EXISTS (
                  SELECT 1 FROM machine_headers h
                   WHERE h.kind = 'project' AND h.machine_id = g.miniapp_machine AND h.machine_id || '.' || h.item_id = g.project_id)))
          ORDER BY g.position`,
      )
      .all()
    return rows.flatMap((r): GridPanel[] => {
      if (r.kind === 'session') return r.session_id === null ? [] : [{ kind: 'session', sessionId: r.session_id }]
      if (r.miniapp_id === null) return []
      const span = GridSpan.safeParse({ cols: r.span_cols, rows: r.span_rows })
      return [{
        kind: 'app',
        projectId: r.project_id,
        appId: r.miniapp_id,
        ...(r.miniapp_machine && r.project_id === null ? { machine: r.miniapp_machine } : {}),
        ...(span.success ? { span: span.data } : {}),
      }]
    })
  }

  setGridView(
    panels: readonly GridPanel[],
    remote: (sessionId: string) => boolean = () => false,
    appMachine: (panel: Extract<GridPanel, { kind: 'app' }>) => string | null = () => null,
  ): void {
    const del = this.db.prepare(`DELETE FROM grid_layout`)
    const ins = this.db.prepare(
      `INSERT OR IGNORE INTO grid_layout (panel_key, kind, session_id, project_id, miniapp_id, position, span_cols, span_rows)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    const insRemote = this.db.prepare(
      `INSERT OR IGNORE INTO grid_layout (panel_key, kind, session_id, remote_session_id, position) VALUES (?, 'session', NULL, ?, ?)`,
    )
    const insRemoteApp = this.db.prepare(
      `INSERT OR IGNORE INTO grid_layout (panel_key, kind, session_id, project_id, miniapp_id, remote_miniapp_id, miniapp_machine, position, span_cols, span_rows)
       VALUES (?, 'app', NULL, ?, NULL, ?, ?, ?, ?, ?)`,
    )
    this.db.transaction(() => {
      del.run()
      panels.forEach((p, i) => {
        if (p.kind === 'session' && remote(p.sessionId)) insRemote.run(`session:${p.sessionId}`, p.sessionId, i)
        else if (p.kind === 'session') ins.run(`session:${p.sessionId}`, 'session', p.sessionId, null, null, i, null, null)
        else {
          const machine = appMachine(p)
          if (machine) {
            insRemoteApp.run(miniappPanelKey(p.projectId, p.appId, machine), p.projectId, p.appId, machine, i, p.span?.cols ?? null, p.span?.rows ?? null)
            return
          }
          ins.run(p.projectId === null ? userFolderPanelKey(p.appId) : miniappPanelKey(p.projectId, p.appId), 'app', null, p.projectId, p.appId, i, p.span?.cols ?? null, p.span?.rows ?? null)
        }
      })
    })()
  }
}
