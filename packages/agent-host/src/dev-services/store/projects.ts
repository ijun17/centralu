import type Database from 'better-sqlite3'
import type { ProjectInfo, SavedCommand, ToolDefaults } from '@cc/protocol'
import { asObj, filled, isObj } from '../../kernel/json-value.js'
import { parseJson, readJsonList } from '../../kernel/json.js'
import { z } from 'zod'
import { writeStoreKey } from './store-keys.js'
import { createListeners } from '@cc/common'

export const placeKey = (projectId: string) => `place_of:${projectId}`

export class ProjectRootsSignal {
  private readonly listeners = createListeners((err) => console.error('[store] project-roots listener failed:', err))
  private pending = false

  onChanged(listener: () => void): () => void {
    return this.listeners.add(listener)
  }

  committed(): void {
    if (this.pending) return
    this.pending = true
    queueMicrotask(() => {
      this.pending = false
      this.listeners.emit()
    })
  }
}

type PlaceFrom = { hub: { id: string; name: string }; project: { id: string; name: string } }

export function insertProject(db: Database.Database, p: { id: string; path: string; name: string; trusted?: boolean }): void {
  db.prepare(
    `INSERT INTO projects (id, path, name, created_at, trusted, default_tool) VALUES (?, ?, ?, ?, ?, '')
     ON CONFLICT(path) DO UPDATE SET name = excluded.name`,
  ).run(p.id, p.path, p.name, Date.now(), p.trusted ? 1 : 0)
}

export class ProjectRecords {
  constructor(
    private readonly db: Database.Database,
    private readonly roots: ProjectRootsSignal,
  ) {}

  addProject(p: { id: string; path: string; name: string; trusted?: boolean }): void {
    insertProject(this.db, p)
    this.roots.committed()
  }

  setProjectFolder(id: string, from: string, to: { path: string; name: string }): void {
    this.db.transaction(() => {
      this.db.prepare(`UPDATE sessions SET cwd = ? WHERE project_id = ? AND cwd IS NULL AND worktree_path IS NULL`).run(from, id)
      this.db.prepare(`UPDATE projects SET path = ?, name = ? WHERE id = ?`).run(to.path, to.name, id)
    })()
    this.roots.committed()
  }

  beginPlace(id: string, from: PlaceFrom): void {
    writeStoreKey(this.db, placeKey(id), JSON.stringify({ ...from, begun: true }))
  }

  addPlace(p: { id: string; path: string; name: string }, from: PlaceFrom): void {
    this.db.transaction(() => {
      insertProject(this.db, { ...p, trusted: true })
      writeStoreKey(this.db, placeKey(p.id), JSON.stringify(from))
    })()
    this.roots.committed()
  }

  unfinishedPlaces(): string[] {
    const prefix = placeKey('')
    return this.db
      .prepare<unknown[], { key: string; value: string }>(`SELECT key, value FROM app_settings WHERE substr(key, 1, ?) = ? AND substr(key, ?) NOT IN (SELECT id FROM projects)`)
      .all(prefix.length, prefix, prefix.length + 1)
      .filter((r) => asObj(parseJson(r.value)).begun === true)
      .map((r) => r.key.slice(prefix.length))
  }

  forgetPlace(id: string): void {
    writeStoreKey(this.db, placeKey(id), null)
  }

  placeOf(projectId: string): { hubId: string; projectId: string; hubName?: string } | undefined {
    const row = this.db.prepare<unknown[], { value: string }>(`SELECT value FROM app_settings WHERE key = ?`).get(placeKey(projectId))
    const v = asObj(parseJson(row?.value))
    const hubId = filled(asObj(v.hub).id)
    const hubName = filled(asObj(v.hub).name)
    const from = filled(asObj(v.project).id)
    return hubId && from ? { hubId, projectId: from, ...(hubName ? { hubName } : {}) } : undefined
  }

  listProjects(): Omit<ProjectInfo, 'git' | 'commands' | 'defaultModels'>[] {
    const rows = this.db
      .prepare<unknown[], (Omit<ProjectInfo, 'git' | 'commands' | 'defaultModels' | 'trusted'> & { trusted: number })>(
        `SELECT id, path, name, NULLIF(default_tool, '') as defaultTool, trusted FROM projects ORDER BY sidebar_order, created_at`,
      )
      .all()
    return rows.map((r) => ({ ...r, trusted: r.trusted === 1 }))
  }

  projectCommands(projectId: string): SavedCommand[] {
    const row = this.db.prepare<unknown[], { commands: string }>(`SELECT commands FROM projects WHERE id = ?`).get(projectId)
    return readJsonList(row?.commands, z.unknown()).flatMap((c): SavedCommand[] => {
      if (typeof c === 'string') return [{ command: c }]
      if (isObj(c) && typeof c.command === 'string') {
        const label = c.label
        return [{ command: c.command, ...(typeof label === 'string' && label ? { label } : {}) }]
      }
      return []
    })
  }

  setProjectCommands(projectId: string, commands: readonly SavedCommand[]): void {
    this.db.prepare(`UPDATE projects SET commands = ? WHERE id = ?`).run(JSON.stringify(commands), projectId)
  }

  worktreeSetup(projectId: string): { command: string; copyFiles: string[] } | null {
    const row = this.db.prepare<unknown[], { worktree_setup: string | null }>(`SELECT worktree_setup FROM projects WHERE id = ?`).get(projectId)
    const parsed = asObj(parseJson(row?.worktree_setup))
    const command = typeof parsed.command === 'string' ? parsed.command : ''
    const copyFiles = Array.isArray(parsed.copyFiles)
      ? parsed.copyFiles.filter((f): f is string => typeof f === 'string')
      : []
    if (!command && copyFiles.length === 0) return null
    return { command, copyFiles }
  }

  setWorktreeSetup(projectId: string, setup: { command: string; copyFiles: string[] } | null): void {
    this.db
      .prepare(`UPDATE projects SET worktree_setup = ? WHERE id = ?`)
      .run(setup ? JSON.stringify(setup) : null, projectId)
  }

  worktreeManager(projectId: string): { sessionId: string; baseBranch: string } | null {
    const row = this.db.prepare<unknown[], { worktree_manager: string | null }>(`SELECT worktree_manager FROM projects WHERE id = ?`).get(projectId)
    const parsed = asObj(parseJson(row?.worktree_manager))
    if (typeof parsed.sessionId !== 'string' || !parsed.sessionId) return null
    return {
      sessionId: parsed.sessionId,
      baseBranch: typeof parsed.baseBranch === 'string' ? parsed.baseBranch : '',
    }
  }

  worktreeTrunk(projectId: string): string | null {
    const row = this.db.prepare<unknown[], { worktree_manager: string | null }>(`SELECT worktree_manager FROM projects WHERE id = ?`).get(projectId)
    const parsed = asObj(parseJson(row?.worktree_manager))
    return typeof parsed.baseBranch === 'string' && parsed.baseBranch ? parsed.baseBranch : null
  }

  setWorktreeTrunk(projectId: string, baseBranch: string): void {
    this.setWorktreeManager(projectId, { sessionId: this.worktreeManager(projectId)?.sessionId ?? '', baseBranch })
  }

  setWorktreeManager(projectId: string, manager: { sessionId: string; baseBranch: string } | null): void {
    this.db
      .prepare(`UPDATE projects SET worktree_manager = ? WHERE id = ?`)
      .run(manager ? JSON.stringify(manager) : null, projectId)
  }

  setProjectDefaultTool(projectId: string, tool: string): void {
    this.db.prepare(`UPDATE projects SET default_tool = ? WHERE id = ?`).run(tool, projectId)
  }

  projectToolDefaults(projectId: string): Record<string, ToolDefaults> {
    const row = this.db.prepare<unknown[], { default_models: string | null }>(`SELECT default_models FROM projects WHERE id = ?`).get(projectId)
    const out: Record<string, ToolDefaults> = {}
    for (const [tool, v] of Object.entries(asObj(parseJson(row?.default_models)))) {
      if (!v || typeof v !== 'object') continue
      const { model, effort } = v as { model?: unknown; effort?: unknown }
      out[tool] = {
        model: typeof model === 'string' && model ? model : null,
        effort: typeof effort === 'string' && effort ? effort : null,
      }
    }
    return out
  }

  setProjectToolDefaults(projectId: string, tool: string, d: ToolDefaults): void {
    const row = this.db.prepare<unknown[], { default_models: string | null }>(`SELECT default_models FROM projects WHERE id = ?`).get(projectId)
    const raw = row?.default_models ?? null
    const stored = parseJson(raw)
    if (raw !== null && !isObj(stored)) {
      console.error(`[store] projects.default_models of ${projectId} held ${JSON.stringify(raw.slice(0, 200))}, not a JSON object; replaced by this pick`)
    }
    const all = asObj(stored)
    const next = { ...all, [tool]: { ...asObj(all[tool]), ...d } }
    this.db.prepare(`UPDATE projects SET default_models = ? WHERE id = ?`).run(JSON.stringify(next), projectId)
  }

  projectRoots(): { id: string; path: string; trusted: boolean }[] {
    const rows = this.db
      .prepare<unknown[], { id: string; path: string; trusted: number }>(`SELECT id, path, trusted FROM projects ORDER BY sidebar_order, created_at`)
      .all()
    return rows.map((r) => ({ id: r.id, path: r.path, trusted: r.trusted === 1 }))
  }

  setProjectTrusted(projectId: string, trusted: boolean): boolean {
    const found = this.db.prepare(`UPDATE projects SET trusted = ? WHERE id = ?`).run(trusted ? 1 : 0, projectId).changes > 0
    if (found) this.roots.committed()
    return found
  }

  findProjectByPath(path: string): { id: string } | undefined {
    return this.db.prepare<unknown[], { id: string }>(`SELECT id FROM projects WHERE path = ?`).get(path)
  }

  setProjectOrder(orderedIds: readonly string[]): void {
    const stmt = this.db.prepare(`UPDATE projects SET sidebar_order = ? WHERE id = ?`)
    this.db.transaction(() => orderedIds.forEach((id, i) => stmt.run(i, id)))()
  }
}
