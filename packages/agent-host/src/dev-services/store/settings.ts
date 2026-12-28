import type Database from 'better-sqlite3'
import { isObj, type Obj } from '../../kernel/json-value.js'
import { CommandInfo } from '@cc/protocol'
import { parseJson, readJsonList } from '../../kernel/json.js'

export const SESSION_SETTING_OF =
  `length(key) > length(@sessionId) + 1 AND substr(key, -length(@sessionId) - 1) = ':' || @sessionId` +
  ` AND instr(substr(key, 1, length(key) - length(@sessionId) - 1), ':') = 0`

export type SettingAccess = { appSetting(key: string): string | null; setAppSetting(key: string, value: string): void }

export function flagSetting(settings: SettingAccess, key: string, byDefault: boolean): { read(): boolean; write(on: boolean): void } {
  return {
    read: () => {
      const v = settings.appSetting(key)
      return v === 'true' ? true : v === 'false' ? false : byDefault
    },
    write: (on) => settings.setAppSetting(key, String(on)),
  }
}

export function storedAmount(raw: string | null): number | null {
  const n = Number(raw)
  return raw !== null && raw.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : null
}

export function storedWholeNumber(raw: string | null): number | null {
  const n = storedAmount(raw)
  return n !== null && Number.isSafeInteger(n) ? n : null
}

export type ListSettingAccess = SettingAccess & { deleteAppSetting(key: string): void }

export function asideKeyOf(key: string): string {
  const i = key.lastIndexOf(':')
  return i < 0 ? `${key}.unreadable` : `${key.slice(0, i)}.unreadable${key.slice(i)}`
}

const saidUnreadable = new Map<string, string>()

export function listSetting<T extends object>(
  settings: ListSettingAccess,
  key: string,
  has: (x: Obj) => boolean,
): { read(): T[]; write(items: readonly T[]): void }
export function listSetting(
  settings: ListSettingAccess,
  key: string,
  has: (x: Obj) => boolean,
): { read(): Obj[]; write(items: readonly object[]): void } {
  const usable = (x: unknown): x is Obj => isObj(x) && has(x)
  const stored = (): { raw: string | null; list: unknown[] | null } => {
    const raw = settings.appSetting(key)
    const v = parseJson(raw)
    return { raw, list: Array.isArray(v) ? v : null }
  }
  return {
    read: () => {
      const { raw, list } = stored()
      if (raw !== null && list === null && saidUnreadable.get(key) !== raw) {
        saidUnreadable.set(key, raw)
        console.error(`[store] app_settings.${key} is not a JSON list: ${JSON.stringify(raw.slice(0, 200))}; it reads as empty, and is set aside as app_settings.${asideKeyOf(key)} when next written`)
      }
      return (list ?? []).filter(usable)
    },
    write: (items) => {
      const { raw, list } = stored()
      if (raw !== null && list === null) {
        settings.setAppSetting(asideKeyOf(key), raw)
        console.error(`[store] app_settings.${key} was not a JSON list; what it held is kept as app_settings.${asideKeyOf(key)}`)
      }
      const next = [...items, ...(list ?? []).filter((x) => !usable(x))]
      if (next.length === 0) settings.deleteAppSetting(key)
      else settings.setAppSetting(key, JSON.stringify(next))
    },
  }
}

const ASSISTANT_TOOL_KEY = 'assistant_tool'
const LAST_PICKED_TOOL_KEY = 'last_picked_tool'
const REMOTE_AGENTS_KEY = 'remote_agents'

const OLD_SETTING_KEYS: ReadonlyMap<string, string> = new Map([
  [ASSISTANT_TOOL_KEY, 'orchestrator_tool'],
  ['assistant_mcp_proposals', 'orchestrator_mcp_proposals'],
  ['assistant_skill_proposals', 'orchestrator_skill_proposals'],
  ['assistant_skills', 'orchestrator_skills'],
])

export class SettingsRecords {
  constructor(private readonly db: Database.Database) {}

  saveCommands(tool: string, cwd: string, commands: readonly CommandInfo[]): void {
    this.db
      .prepare(
        `INSERT INTO command_cache (tool, cwd, commands, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(tool, cwd) DO UPDATE SET commands = excluded.commands, updated_at = excluded.updated_at`,
      )
      .run(tool, cwd, JSON.stringify(commands), Date.now())
  }

  loadCommands(tool: string, cwd: string): CommandInfo[] | null {
    const row = this.db
      .prepare<unknown[], { commands: string }>(`SELECT commands FROM command_cache WHERE tool = ? AND cwd = ?`)
      .get(tool, cwd)
    const commands = readJsonList(row?.commands, CommandInfo)
    return commands.length > 0 ? commands : null
  }

  saveWorkspace(layout: unknown): void {
    this.db
      .prepare(
        `INSERT INTO workspace (id, layout, updated_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET layout = excluded.layout, updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(layout), Date.now())
  }

  loadWorkspace(): Obj | null {
    const row = this.db.prepare<unknown[], { layout: string }>(`SELECT layout FROM workspace WHERE id = 1`).get()
    if (!row) return null
    const v = parseJson(row.layout)
    if (isObj(v)) return v
    if (this.brokenWorkspaceSaid !== row.layout) {
      this.brokenWorkspaceSaid = row.layout
      console.error(`[store] the workspace snapshot (workspace row 1) is not a JSON object: ${JSON.stringify(row.layout.slice(0, 2000))}; the window opens as its defaults`)
    }
    return null
  }

  private brokenWorkspaceSaid: string | null = null

  appSetting(key: string): string | null {
    return this.db.prepare<unknown[], { value: string }>(`SELECT value FROM app_settings WHERE key = ?`).get(key)?.value ?? null
  }

  settingKeys(prefix: string): string[] {
    return this.db.prepare<unknown[], { key: string }>(`SELECT key FROM app_settings WHERE substr(key, 1, length(@prefix)) = @prefix`).all({ prefix }).map((r) => r.key)
  }

  amountSetting(key: string): number | null {
    return storedAmount(this.appSetting(key))
  }

  wholeNumberSetting(key: string): number | null {
    return storedWholeNumber(this.appSetting(key))
  }

  setAppSetting(key: string, value: string): void {
    this.db.prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value)
  }

  flag(key: string, byDefault: boolean): { read(): boolean; write(on: boolean): void } {
    return flagSetting(this, key, byDefault)
  }

  list<T extends object>(key: string, has: (x: Obj) => boolean): { read(): T[]; write(items: readonly T[]): void } {
    return listSetting<T>(this, key, has)
  }

  assistantTool(): string | null {
    return this.appSetting(ASSISTANT_TOOL_KEY)
  }

  setAssistantTool(tool: string): void {
    this.setAppSetting(ASSISTANT_TOOL_KEY, tool)
  }

  lastPickedTool(): string | null {
    return this.appSetting(LAST_PICKED_TOOL_KEY)
  }

  setLastPickedTool(tool: string): void {
    this.setAppSetting(LAST_PICKED_TOOL_KEY, tool)
  }

  remoteAgents(): string | null {
    return this.appSetting(REMOTE_AGENTS_KEY)
  }

  setRemoteAgents(list: readonly object[]): void {
    this.setAppSetting(REMOTE_AGENTS_KEY, JSON.stringify(list))
  }

  updateAppSetting(key: string, next: (current: string | null) => string): void {
    this.db.transaction(() => this.setAppSetting(key, next(this.appSetting(key)))).immediate()
  }

  deleteAppSetting(key: string): void {
    const remove = this.db.prepare(`DELETE FROM app_settings WHERE key = ?`)
    const old = OLD_SETTING_KEYS.get(key)
    this.db.transaction(() => {
      remove.run(key)
      if (old !== undefined) remove.run(old)
    })()
  }
}
