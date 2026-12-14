import type Database from 'better-sqlite3'
import { APP_SERVER_PREFIX, appKeyOf, sameApp } from '@cc/protocol'
import { isObj } from '../../kernel/json-value.js'
import { parseJson } from '../../kernel/json.js'
import type { SettingsRecords } from './settings.js'
import type { ProjectRootsSignal } from './projects.js'

export const ADOPTED_USER_APPS_KEY = 'apps.adoptedUserApps'
const APP_BUILDERS_KEY = 'apps.builders'
const VIEW_PORTS_KEY = 'apps.viewPorts'
const ATTACHED_PREFIX = 'session_apps:'

export type AdoptedRecord = { projectId: string; mark: string; at: number }

export class UserAppAdoptionRecords {
  constructor(
    private readonly db: Database.Database,
    private readonly settings: SettingsRecords,
    private readonly roots: ProjectRootsSignal,
  ) {}

  adopted(): Record<string, AdoptedRecord> {
    const raw = parseJson(this.settings.appSetting(ADOPTED_USER_APPS_KEY))
    const out: Record<string, AdoptedRecord> = {}
    if (!isObj(raw)) return out
    for (const [id, r] of Object.entries(raw)) {
      if (isObj(r) && typeof r.projectId === 'string' && typeof r.mark === 'string' && typeof r.at === 'number') out[id] = { projectId: r.projectId, mark: r.mark, at: r.at }
    }
    return out
  }

  builders(): string | null {
    return this.settings.appSetting(APP_BUILDERS_KEY)
  }

  carry(appId: string, project: { path: string; name: string; newId: string }, mark: string): { projectId: string; sessions: string[] } {
    const moved = this.db.transaction(() => {
      const known = this.db.prepare<unknown[], { id: string }>(`SELECT id FROM projects WHERE path = ?`).get(project.path)
      const projectId = known?.id ?? project.newId
      if (!known) {
        this.db
          .prepare(`INSERT INTO projects (id, path, name, created_at, trusted) VALUES (?, ?, ?, ?, 1)`)
          .run(projectId, project.path, project.name, Date.now())
      }
      const from = appKeyOf(null, appId)
      const to = appKeyOf(projectId, appId)
      this.db
        .prepare(
          `INSERT OR IGNORE INTO app_permissions (app_key, project_id, capability, text, decision, uses_stamp, decided_at)
           SELECT ?, ?, capability, text, decision, uses_stamp, decided_at FROM app_permissions WHERE app_key = ?`,
        )
        .run(to, projectId, from)
      this.db
        .prepare(
          `INSERT OR IGNORE INTO app_permissions (app_key, project_id, capability, text, decision, uses_stamp, decided_at)
           SELECT app_key, project_id, ?, text, decision, uses_stamp, decided_at FROM app_permissions WHERE capability = ?`,
        )
        .run(`app:${to}`, `app:${from}`)
      this.db.prepare(`UPDATE app_runs SET project_id = ? WHERE project_id IS NULL AND app_id = ?`).run(projectId, appId)
      this.db.prepare(`UPDATE app_run_failures SET project_id = ? WHERE project_id IS NULL AND app_id = ?`).run(projectId, appId)
      const sessions = (
        this.db
          .prepare<unknown[], { id: string }>(
            `SELECT id FROM sessions
              WHERE project_id IS NULL AND app_id = ? AND deleted_at IS NULL AND is_assistant = 0 AND scope_session_ids IS NULL`,
          )
          .all(appId)
      )
        .map((r) => r.id)
      const move = this.db.prepare(`UPDATE sessions SET project_id = ? WHERE id = ? AND project_id IS NULL AND deleted_at IS NULL`)
      for (const id of sessions) move.run(projectId, id)
      const has = this.db.prepare(`SELECT 1 FROM grid_layout WHERE panel_key = ?`).get(`app:${to}`)
      if (has) this.db.prepare(`DELETE FROM grid_layout WHERE panel_key = ?`).run(`app:${from}`)
      else
        this.db
          .prepare(`UPDATE grid_layout SET panel_key = ?, project_id = ? WHERE panel_key = ? AND kind = 'app' AND project_id IS NULL AND app_id = ?`)
          .run(`app:${to}`, projectId, `app:${from}`, appId)
      this.updateJson(APP_BUILDERS_KEY, (map) => {
        if (typeof map[from] === 'string' && map[to] === undefined) map[to] = map[from]
      })
      this.updateJson(VIEW_PORTS_KEY, (book) => {
        const assigned = book.assigned
        if (isObj(assigned) && typeof assigned[from] === 'number' && assigned[to] === undefined) assigned[to] = assigned[from]
      })
      const attached = this.db.prepare<unknown[], {
        key: string
        value: string
      }>(`SELECT key, value FROM app_settings WHERE key LIKE ? ESCAPE '\\'`).all(`${ATTACHED_PREFIX.replace(/_/g, '\\_')}%`)
      for (const row of attached) {
        const list = parseJson(row.value)
        if (!Array.isArray(list)) continue
        let changed = false
        for (const r of list) {
          if (isObj(r) && r.projectId === null && r.appId === appId) {
            r.projectId = projectId
            changed = true
          }
        }
        if (changed) this.settings.setAppSetting(row.key, JSON.stringify(list))
      }
      const names = this.db.prepare<unknown[], { key: string; value: string }>(`SELECT key, value FROM app_settings WHERE key LIKE ? ESCAPE '\\'`).all('session\\_app\\_names:%')
      for (const row of names) {
        const book = parseJson(row.value)
        if (!isObj(book) || typeof book[from] !== 'string' || book[to] !== undefined) continue
        book[to] = book[from]
        delete book[from]
        this.settings.setAppSetting(row.key, JSON.stringify(book))
      }
      const assistants = this.db.prepare<unknown[], { id: string }>(`SELECT id FROM sessions WHERE is_assistant = 1 AND deleted_at IS NULL`).all()
      for (const { id } of assistants) {
        const book = parseJson(this.settings.appSetting(`session_app_names:${id}`))
        const server = isObj(book) ? book[to] : undefined
        if (typeof server !== 'string' || !server.startsWith(APP_SERVER_PREFIX)) continue
        const raw = parseJson(this.settings.appSetting(`${ATTACHED_PREFIX}${id}`))
        const list: unknown[] = Array.isArray(raw) ? raw : []
        if (list.some((r) => isObj(r) && typeof r.appId === 'string' && (r.projectId === null || typeof r.projectId === 'string') && sameApp({ projectId: r.projectId, appId: r.appId }, { projectId, appId }))) continue
        list.push({ projectId, appId, server, consent: 'none', at: Date.now() })
        this.settings.setAppSetting(`${ATTACHED_PREFIX}${id}`, JSON.stringify(list))
      }
      const layout = this.settings.loadWorkspace()
      if (isObj(layout)) {
        let changed = false
        const spans = layout.appSpans
        if (isObj(spans) && spans[from] !== undefined && spans[to] === undefined) {
          spans[to] = spans[from]
          changed = true
        }
        const open = layout.focusedApp
        if (isObj(open) && open.projectId === null && open.appId === appId && !open.machine) {
          layout.focusedApp = { projectId, appId }
          changed = true
        }
        if (changed) this.settings.saveWorkspace(layout)
      }
      this.updateJson(ADOPTED_USER_APPS_KEY, (adopted) => {
        adopted[appId] = { projectId, mark, at: Date.now() }
      })
      return { projectId, sessions }
    })()
    this.roots.committed()
    return moved
  }

  forget(appId: string, mark: string): void {
    this.updateJson(ADOPTED_USER_APPS_KEY, (adopted) => {
      const r = adopted[appId]
      if (isObj(r) && r.mark === mark) delete adopted[appId]
    })
  }

  private updateJson(key: string, edit: (value: Record<string, unknown>) => void): void {
    const raw = parseJson(this.settings.appSetting(key))
    const value: Record<string, unknown> = isObj(raw) ? raw : {}
    const before = JSON.stringify(value)
    edit(value)
    if (JSON.stringify(value) !== before) this.settings.setAppSetting(key, JSON.stringify(value))
  }
}
