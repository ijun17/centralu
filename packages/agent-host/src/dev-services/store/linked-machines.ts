import { oneRow } from './rows.js'
import type Database from 'better-sqlite3'
import { isObj } from '../../kernel/json-value.js'
import { parseJson } from '../../kernel/json.js'
import { storedWholeNumber, type SettingsRecords } from './settings.js'

export type LinkedMachineRow = {
  id: string
  name: string
  sshTarget: string
  remote: { shell: 'posix' | 'powershell' | 'wsl'; wslDistro?: string | null; command?: string | null; dataDir?: string | null }
  slot: number
  addedAt: number
  acceptedVersions: string | null
  autoReconnect?: boolean
  lastConnectedAt?: number
  revoked?: Record<string, number>
  mark?: string | null
}

const LINK_SLOT_KEY = 'links.slotHighWater'

const SEEN_KEY = 'links.lastConnected.'

const REVOKED_KEY = 'links.revoked.'
const DATA_DIR_KEY = 'links.dataDir.'
const MARK_KEY = 'links.mark.'

const REVOKED_MOST = 256

const MIRRORED_KEY = 'links.mirrored.'

const connectColumn = (autoReconnect: boolean | undefined): string | null => (autoReconnect === false ? 'when_needed' : null)

export class LinkedMachineRecords {
  constructor(private readonly db: Database.Database, private readonly settings: SettingsRecords) {}

  listLinkedMachines(): LinkedMachineRow[] {
    const rows = this.db
      .prepare<unknown[], {
      id: string
      name: string
      ssh_target: string
      shell: string
      wsl_distro: string | null
      command: string | null
      slot: number
      added_at: number
      accepted_versions: string | null
      connect: string | null
    }>(
        `SELECT id, name, ssh_target, shell, wsl_distro, command, slot, added_at, accepted_versions, connect
           FROM linked_machines ORDER BY added_at, id`,
      )
      .all()
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      sshTarget: r.ssh_target,
      remote: { shell: r.shell === 'powershell' || r.shell === 'wsl' ? r.shell : 'posix', wslDistro: r.wsl_distro, command: r.command, dataDir: this.settings.appSetting(`${DATA_DIR_KEY}${r.id}`) },
      slot: r.slot,
      addedAt: r.added_at,
      acceptedVersions: r.accepted_versions,
      autoReconnect: r.connect !== 'when_needed',
      ...this.lastSeen(r.id),
      ...this.revokedOf(r.id),
      mark: this.settings.appSetting(`${MARK_KEY}${r.id}`),
    }))
  }

  private revokedOf(id: string): { revoked?: Record<string, number> } {
    const raw = this.settings.appSetting(`${REVOKED_KEY}${id}`)
    if (raw === null) return {}
    const parsed = parseJson(raw)
    if (!isObj(parsed)) return {}
    const revoked: Record<string, number> = {}
    for (const [credential, at] of Object.entries(parsed)) if (typeof at === 'number' && Number.isFinite(at) && at > 0) revoked[credential] = at
    return Object.keys(revoked).length > 0 ? { revoked } : {}
  }

  setLinkedMachineRevoked(id: string, revoked: Record<string, number>): void {
    if (!this.db.prepare(`SELECT 1 FROM linked_machines WHERE id = ?`).get(id)) return
    const newest = Object.entries(revoked).sort(([, a], [, b]) => b - a).slice(0, REVOKED_MOST)
    if (newest.length === 0) this.settings.deleteAppSetting(`${REVOKED_KEY}${id}`)
    else this.settings.setAppSetting(`${REVOKED_KEY}${id}`, JSON.stringify(Object.fromEntries(newest)))
  }

  private lastSeen(id: string): { lastConnectedAt?: number } {
    const at = Number(this.settings.appSetting(`${SEEN_KEY}${id}`))
    return Number.isSafeInteger(at) && at > 0 ? { lastConnectedAt: at } : {}
  }

  setLinkedMachineSeen(id: string, at: number): void {
    if (this.db.prepare(`SELECT 1 FROM linked_machines WHERE id = ?`).get(id)) this.settings.setAppSetting(`${SEEN_KEY}${id}`, String(Math.floor(at)))
  }

  setLinkedMachineMark(id: string, mark: string | null): void {
    if (!mark) this.settings.deleteAppSetting(`${MARK_KEY}${id}`)
    else if (this.db.prepare(`SELECT 1 FROM linked_machines WHERE id = ?`).get(id)) this.settings.setAppSetting(`${MARK_KEY}${id}`, mark)
  }

  addLinkedMachine(m: Omit<LinkedMachineRow, 'slot'>): LinkedMachineRow {
    return this.db.transaction(() => {
      const used = oneRow(this.db.prepare<unknown[], { s: number | null }>(`SELECT MAX(slot) AS s FROM linked_machines`).get()).s ?? 0
      const slot = Math.max(used, this.slotHighWater()) + 1
      this.db
        .prepare(
          `INSERT INTO linked_machines (id, name, ssh_target, shell, wsl_distro, command, slot, added_at, accepted_versions, connect)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(m.id, m.name, m.sshTarget, m.remote.shell, m.remote.wslDistro ?? null, m.remote.command ?? null, slot, m.addedAt, m.acceptedVersions, connectColumn(m.autoReconnect))
      this.settings.setAppSetting(LINK_SLOT_KEY, String(slot))
      if (m.remote.dataDir) this.settings.setAppSetting(`${DATA_DIR_KEY}${m.id}`, m.remote.dataDir)
      this.setLinkedMachineMark(m.id, m.mark ?? null)
      return { ...m, autoReconnect: m.autoReconnect !== false, slot }
    })()
  }

  private slotHighWater(): number {
    const raw = this.settings.appSetting(LINK_SLOT_KEY)
    if (raw === null) return 0
    const n = storedWholeNumber(raw)
    if (n !== null) return n
    console.error(`[store] app_settings.${LINK_SLOT_KEY} holds ${JSON.stringify(raw.slice(0, 40))}, not a slot; the next linked machine takes the slot after the highest in use`)
    return 0
  }

  removeLinkedMachine(id: string): void {
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM machine_headers WHERE machine_id = ?`).run(id)
      this.db.prepare(`DELETE FROM grid_layout WHERE remote_session_id IS NOT NULL AND substr(remote_session_id, 1, ?) = ?`).run(id.length + 1, `${id}.`)
      this.db.prepare(`DELETE FROM grid_layout WHERE remote_miniapp_id IS NOT NULL AND miniapp_machine = ?`).run(id)
      this.db.prepare(`DELETE FROM linked_machines WHERE id = ?`).run(id)
      this.settings.deleteAppSetting(`${SEEN_KEY}${id}`)
      this.settings.deleteAppSetting(`${REVOKED_KEY}${id}`)
      this.settings.deleteAppSetting(`${DATA_DIR_KEY}${id}`)
      this.settings.deleteAppSetting(`${MARK_KEY}${id}`)
      this.settings.deleteAppSetting(`${MIRRORED_KEY}${id}.session`)
      this.settings.deleteAppSetting(`${MIRRORED_KEY}${id}.project`)
    })()
  }

  setLinkedMachineAcceptedVersions(id: string, key: string | null): void {
    this.db.prepare(`UPDATE linked_machines SET accepted_versions = ? WHERE id = ?`).run(key, id)
  }

  setLinkedMachineAutoReconnect(id: string, autoReconnect: boolean): void {
    this.db.prepare(`UPDATE linked_machines SET connect = ? WHERE id = ?`).run(connectColumn(autoReconnect), id)
  }

  machineHeaders(machineId: string, kind: 'session' | 'project'): unknown[] | null {
    if (this.settings.appSetting(`${MIRRORED_KEY}${machineId}.${kind}`) === null) return null
    const rows = this.db
      .prepare<unknown[], { info: string }>(`SELECT info FROM machine_headers WHERE machine_id = ? AND kind = ? ORDER BY position, item_id`)
      .all(machineId, kind)
    return rows.flatMap((r) => {
      const info = parseJson(r.info)
      return info === undefined ? [] : [info]
    })
  }

  replaceMachineHeaders(machineId: string, kind: 'session' | 'project', items: readonly { id: string }[]): void {
    const del = this.db.prepare(`DELETE FROM machine_headers WHERE machine_id = ? AND kind = ?`)
    const ins = this.db.prepare(`INSERT OR REPLACE INTO machine_headers (machine_id, kind, item_id, info, position) VALUES (?, ?, ?, ?, ?)`)
    this.db.transaction(() => {
      if (!this.db.prepare(`SELECT 1 FROM linked_machines WHERE id = ?`).get(machineId)) return
      del.run(machineId, kind)
      items.forEach((item, i) => ins.run(machineId, kind, item.id, JSON.stringify(item), i))
      this.settings.setAppSetting(`${MIRRORED_KEY}${machineId}.${kind}`, '1')
    })()
  }

  upsertMachineSession(machineId: string, item: { id: string }): void {
    if (!this.db.prepare(`SELECT 1 FROM linked_machines WHERE id = ?`).get(machineId)) return
    const { p: pos } = oneRow(
      this.db
        .prepare<unknown[], { p: number }>(`SELECT COALESCE(MAX(position), -1) + 1 AS p FROM machine_headers WHERE machine_id = ? AND kind = 'session'`)
        .get(machineId),
    )
    this.db
      .prepare(
        `INSERT INTO machine_headers (machine_id, kind, item_id, info, position) VALUES (?, 'session', ?, ?, ?)
         ON CONFLICT (machine_id, kind, item_id) DO UPDATE SET info = excluded.info`,
      )
      .run(machineId, item.id, JSON.stringify(item), pos)
  }

  machineSession(machineId: string, sessionId: string): unknown {
    const row = this.db
      .prepare<unknown[], { info: string }>(`SELECT info FROM machine_headers WHERE machine_id = ? AND kind = 'session' AND item_id = ?`)
      .get(machineId, sessionId)
    return parseJson(row?.info)
  }

  patchMachineSessions(machineId: string, patches: readonly (readonly [sessionId: string, patch: Record<string, unknown>])[]): void {
    this.db.transaction(() => {
      for (const [sessionId, patch] of patches) this.patchMachineSession(machineId, sessionId, patch)
    })()
  }

  patchMachineSession(machineId: string, sessionId: string, patch: Record<string, unknown>): void {
    const info = this.machineSession(machineId, sessionId)
    if (!isObj(info)) return
    const next = { ...info, ...patch }
    this.db
      .prepare(`UPDATE machine_headers SET info = ? WHERE machine_id = ? AND kind = 'session' AND item_id = ?`)
      .run(JSON.stringify(next), machineId, sessionId)
  }

  removeMachineSession(machineId: string, sessionId: string): void {
    this.db.prepare(`DELETE FROM machine_headers WHERE machine_id = ? AND kind = 'session' AND item_id = ?`).run(machineId, sessionId)
  }
}
