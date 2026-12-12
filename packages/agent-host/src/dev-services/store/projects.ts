import type Database from 'better-sqlite3'
import type { ProjectInfo, SavedCommand, ToolDefaults } from '@cc/protocol'
import { asObj, filled, isObj } from '../../kernel/json-value.js'
import { parseJson, readJsonList } from '../../kernel/json.js'
import { z } from 'zod'
import { writeStoreKey } from './store-keys.js'

/** The app setting that records which hub's project a place was made from (#2677, `ProjectRecords.beginPlace`) */
export const placeKey = (projectId: string) => `place_of:${projectId}`

/** The hub and project a place is made from */
type PlaceFrom = { hub: { id: string; name: string }; project: { id: string; name: string } }

/** The projects table: what a project remembers (its commands, worktree setup, tool defaults, trust) and where it sits in the sidebar */
export class ProjectRecords {
  constructor(private readonly db: Database.Database) {}

  /**
   * `trusted` is the trust a NEW row starts with (#655); absent means untrusted. It is an insert-only
   * value: registering a path that already has a row renames it and leaves its trust alone, so neither an earlier
   * "no" nor a later "yes" is overwritten by a second registration.
   */
  addProject(p: { id: string; path: string; name: string; trusted?: boolean }): void {
    this.db
      .prepare(
        `INSERT INTO projects (id, path, name, created_at, trusted) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET name = excluded.name`,
      )
      .run(p.id, p.path, p.name, Date.now(), p.trusted ? 1 : 0)
  }

  /**
   * A place (#2677) begun: the record of the hub and project it is made from (`place_of:<id>`, an app setting, so no store
   * step), written before its folder is and marked `begun` until `addPlace` writes its row. The trash's project purge
   * deletes the record with the row
   */
  beginPlace(id: string, from: PlaceFrom): void {
    writeStoreKey(this.db, placeKey(id), JSON.stringify({ ...from, begun: true }))
  }

  /** A place made: its project row, trusted, and its record without the `begun` mark, in one transaction */
  addPlace(p: { id: string; path: string; name: string }, from: PlaceFrom): void {
    this.db.transaction(() => {
      this.addProject({ ...p, trusted: true })
      writeStoreKey(this.db, placeKey(p.id), JSON.stringify(from))
    })()
  }

  /**
   * The ids of places still marked `begun` that have no project row: a host stopped while making them. A record with no
   * row and no mark is left alone: a build before places leaves one when it deletes a place, whose folder is the person's
   */
  unfinishedPlaces(): string[] {
    const prefix = placeKey('')
    return this.db
      .prepare<unknown[], { key: string; value: string }>(`SELECT key, value FROM app_settings WHERE substr(key, 1, ?) = ? AND substr(key, ?) NOT IN (SELECT id FROM projects)`)
      .all(prefix.length, prefix, prefix.length + 1)
      .filter((r) => asObj(parseJson(r.value)).begun === true)
      .map((r) => r.key.slice(prefix.length))
  }

  /** The ids of the places made here that are still places: a record with a project row (`settlePlaces`) */
  madePlaces(): string[] {
    const prefix = placeKey('')
    return this.db
      .prepare<unknown[], { key: string }>(`SELECT key FROM app_settings WHERE substr(key, 1, ?) = ? AND substr(key, ?) IN (SELECT id FROM projects)`)
      .all(prefix.length, prefix, prefix.length + 1)
      .map((r) => r.key.slice(prefix.length))
  }

  /** A place's record let go: an unfinished one's once its folder is, a kept one's so it is this machine's own project (`settlePlace`) */
  forgetPlace(id: string): void {
    writeStoreKey(this.db, placeKey(id), null)
  }

  /** The hub and project a place was made from (`beginPlace`), as `ProjectInfo.placeOf`; none for any other project or a record that does not read as one */
  placeOf(projectId: string): { hubId: string; projectId: string } | undefined {
    const row = this.db.prepare<unknown[], { value: string }>(`SELECT value FROM app_settings WHERE key = ?`).get(placeKey(projectId))
    const v = asObj(parseJson(row?.value))
    const hubId = filled(asObj(v.hub).id)
    const from = filled(asObj(v.project).id)
    return hubId && from ? { hubId, projectId: from } : undefined
  }

  /**
   * `commands` is left out (issue #44), `projectCommands` reads it: the column holds JSON and every caller here wants a
   * path or a name. The row type states the omission, so a field added to `ProjectInfo` is not silently cast away.
   */
  listProjects(): Omit<ProjectInfo, 'git' | 'commands' | 'defaultModels'>[] {
    const rows = this.db
      .prepare<unknown[], (Omit<ProjectInfo, 'git' | 'commands' | 'defaultModels' | 'trusted'> & { trusted: number })>(
        `SELECT id, path, name, default_tool as defaultTool, trusted FROM projects ORDER BY sidebar_order, created_at`,
      )
      .all()
    // SQLite has no boolean — passing 0/1 straight through would still satisfy `if (p.trusted)` on screen, but fail schema validation
    return rows.map((r) => ({ ...r, trusted: r.trusted === 1 }))
  }

  /**
   * The shell commands saved on a project (issue #44). Unreadable JSON reads as "none": a corrupt row must not take the
   * project list, and with it the sidebar, down; the worst it costs is a menu filled in again.
   */
  projectCommands(projectId: string): SavedCommand[] {
    const row = this.db.prepare<unknown[], { commands: string }>(`SELECT commands FROM projects WHERE id = ?`).get(projectId)
    // Old rows are an array of strings (before labels, ~2026-09-06) — upgraded on read, and the next save fixes the new shape
    return readJsonList(row?.commands, z.unknown()).flatMap((c): SavedCommand[] => {
      if (typeof c === 'string') return [{ command: c }]
      if (isObj(c) && typeof c.command === 'string') {
        const label = c.label
        return [{ command: c.command, ...(typeof label === 'string' && label ? { label } : {}) }]
      }
      return []
    })
  }

  /** The whole list at once — add and delete both arrive here as "it looks like this now" */
  setProjectCommands(projectId: string, commands: readonly SavedCommand[]): void {
    this.db.prepare(`UPDATE projects SET commands = ? WHERE id = ?`).run(JSON.stringify(commands), projectId)
  }

  /**
   * The worktree provisioning setup (#69). null means nothing runs — it is not enforced.
   * The same rule as projectCommands: read whole, written whole.
   */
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

  /**
   * This project's worktree manager slot and trunk (#76). **Whether the session it names still exists is not checked
   * here**: the sessions module owns that judgment, and a second copy of it could disagree.
   */
  worktreeManager(projectId: string): { sessionId: string; baseBranch: string } | null {
    const row = this.db.prepare<unknown[], { worktree_manager: string | null }>(`SELECT worktree_manager FROM projects WHERE id = ?`).get(projectId)
    const parsed = asObj(parseJson(row?.worktree_manager))
    if (typeof parsed.sessionId !== 'string' || !parsed.sessionId) return null
    return {
      sessionId: parsed.sessionId,
      baseBranch: typeof parsed.baseBranch === 'string' ? parsed.baseBranch : '',
    }
  }

  /**
   * The project's worktree trunk (#76), kept in the worktree manager slot's row (#561): read whatever the slot's session, since
   * the trunk is the project's, not a manager's. Empty or unreadable: none.
   */
  worktreeTrunk(projectId: string): string | null {
    const row = this.db.prepare<unknown[], { worktree_manager: string | null }>(`SELECT worktree_manager FROM projects WHERE id = ?`).get(projectId)
    const parsed = asObj(parseJson(row?.worktree_manager))
    return typeof parsed.baseBranch === 'string' && parsed.baseBranch ? parsed.baseBranch : null
  }

  /**
   * Sets the trunk, keeping the slot's session id when there is one, so an older build still finds the worktree manager it made
   * there (agent-host/store-migrations.md "Migration steps: expand, then contract": the shape is expanded, not changed)
   */
  setWorktreeTrunk(projectId: string, baseBranch: string): void {
    this.setWorktreeManager(projectId, { sessionId: this.worktreeManager(projectId)?.sessionId ?? '', baseBranch })
  }

  setWorktreeManager(projectId: string, manager: { sessionId: string; baseBranch: string } | null): void {
    this.db
      .prepare(`UPDATE projects SET worktree_manager = ? WHERE id = ?`)
      .run(manager ? JSON.stringify(manager) : null, projectId)
  }

  /**
   * The tool a new session in this project starts on. Written when a session is created with an explicit tool, so a
   * Codex user does not re-pick the pill on every new session over the 'claude' set at project creation.
   */
  setProjectDefaultTool(projectId: string, tool: string): void {
    this.db.prepare(`UPDATE projects SET default_tool = ? WHERE id = ?`).run(tool, projectId)
  }

  /**
   * The last model and effort chosen becomes the default (#69), **per tool** (#107). Unparsable JSON reads as "none",
   * for the reason `projectCommands` gives: losing one remembered value costs a click.
   */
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

  /**
   * Only one tool's slot is rewritten — another tool's remembered value has nothing to do with this choice (#107). It is
   * written over the stored value, not over this build's reading of it (#384): what a newer build keeps next to a
   * tool's model and effort, and a tool this build does not know, stay as they were. A value that is not a JSON object
   * is replaced, and named on stderr with what it held.
   */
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

  /**
   * The projects the app runtime sees — root path and trust (M4 A-2). Not worktrees: an app instance per copy would run
   * the same app several times over one data folder; an app reads only from a registered root.
   */
  projectRoots(): { id: string; path: string; trusted: boolean }[] {
    const rows = this.db
      .prepare<unknown[], { id: string; path: string; trusted: number }>(`SELECT id, path, trusted FROM projects ORDER BY sidebar_order, created_at`)
      .all()
    return rows.map((r) => ({ id: r.id, path: r.path, trusted: r.trusted === 1 }))
  }

  /** @returns whether the project existed — this does not silently succeed on an unknown id */
  setProjectTrusted(projectId: string, trusted: boolean): boolean {
    return this.db.prepare(`UPDATE projects SET trusted = ? WHERE id = ?`).run(trusted ? 1 : 0, projectId).changes > 0
  }

  findProjectByPath(path: string): { id: string } | undefined {
    return this.db.prepare<unknown[], { id: string }>(`SELECT id FROM projects WHERE path = ?`).get(path)
  }

  /**
   * Saves the sidebar order, **renumbering the whole list**: moving only neighbors needs a reshuffle once values pack
   * too tight and drifts if the list changed in between, and a sidebar is short.
   */
  setProjectOrder(orderedIds: readonly string[]): void {
    const stmt = this.db.prepare(`UPDATE projects SET sidebar_order = ? WHERE id = ?`)
    this.db.transaction(() => orderedIds.forEach((id, i) => stmt.run(i, id)))()
  }
}
