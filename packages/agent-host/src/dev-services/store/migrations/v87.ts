import { MigrationRange, type MigrationStep } from './context.js'
import { MIRRORED_COLUMNS, MIRRORED_SETTING_KEYS, MIRRORED_TABLES, followedColumns, mirroredKey, oldColumn } from './v86.js'

const EITHER_WAY = MIRRORED_SETTING_KEYS.flatMap(([old, name]) => [[old, name], [name, old]] as const)

type Side = { table: string; names: string[] }

export class StepsV87 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 87,
        breaksOlderReaders: false,
        run: () => {
          for (const name of MIRRORED_TABLES) this.keepTablesEqual(`app_${name}`, `miniapp_${name}`)
          for (const [table, columns] of MIRRORED_COLUMNS) this.followNewColumns(table, columns)
          this.keepSettingsEqual()
        },
      },
    ]
  }

  private setTrigger(name: string, when: string, body: string): void {
    const sql = `CREATE TRIGGER ${name} AFTER ${when} BEGIN ${body} END`
    const held = this.db.prepare<unknown[], { sql: string }>(`SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?`).get(name)
    if (held?.sql === sql) return
    this.db.exec(`DROP TRIGGER IF EXISTS ${name}; ${sql}`)
  }

  private keepTablesEqual(old: string, now: string): void {
    if (!this.hasTable(old)) return
    const columns = this.db.prepare<unknown[], { name: string; pk: number }>(`PRAGMA table_info(${now})`).all()
    const names = columns.map((c) => c.name)
    const keys = columns.filter((c) => c.pk > 0).map((c) => c.name)
    this.followRows({ table: old, names: names.map(oldColumn) }, { table: now, names }, keys)
    this.followRows({ table: now, names }, { table: old, names: names.map(oldColumn) }, keys.map(oldColumn))
  }

  private followRows(from: Side, to: Side, keys: string[]): void {
    const list = to.names.join(', ')
    const values = from.names.map((n) => `NEW.${n}`).join(', ')
    const same = (row: 'NEW' | 'OLD') => keys.map((k) => `${k} = ${row}.${k}`).join(' AND ')
    const change = (row: 'NEW' | 'OLD') => `UPDATE ${to.table} SET (${list}) = (SELECT ${values}) WHERE ${same(row)} AND (${list}) IS NOT (${values});`
    const add = `INSERT INTO ${to.table} (${list}) SELECT ${values} WHERE NOT EXISTS (SELECT 1 FROM ${to.table} WHERE ${same('NEW')});`
    this.setTrigger(`${to.table}_added`, `INSERT ON ${from.table}`, `${change('NEW')} ${add}`)
    this.setTrigger(`${to.table}_changed`, `UPDATE ON ${from.table}`, change('OLD'))
    this.setTrigger(`${to.table}_removed`, `DELETE ON ${from.table}`, `DELETE FROM ${to.table} WHERE ${same('OLD')};`)
  }

  private followNewColumns(table: string, columns: readonly string[]): void {
    const held = new Set(this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(${table})`).all().map((c) => c.name))
    if (!columns.map(oldColumn).every((c) => held.has(c))) return
    const taken = columns.map((c) => `NEW.${c} IS NOT NULL`).join(' OR ')
    const differs = columns.map((c) => `NEW.${oldColumn(c)} IS NOT NEW.${c}`).join(' OR ')
    const follow = followedColumns(table, columns.map(oldColumn), columns)
    this.setTrigger(`${table}_app_added`, `INSERT ON ${table} WHEN (${taken}) AND (${differs})`, follow)
    this.setTrigger(`${table}_app_changed`, `UPDATE OF ${columns.join(', ')} ON ${table} WHEN ${differs}`, follow)
  }

  private keepSettingsEqual(): void {
    const other = (key: string) => mirroredKey(EITHER_WAY, key)
    const follow = [
      `UPDATE app_settings SET value = NEW.value WHERE key = ${other('NEW.key')} AND value IS NOT NEW.value;`,
      `INSERT INTO app_settings (key, value) SELECT ${other('NEW.key')}, NEW.value WHERE NOT EXISTS (SELECT 1 FROM app_settings WHERE key = ${other('NEW.key')});`,
    ].join(' ')
    this.setTrigger('app_settings_miniapp_added', `INSERT ON app_settings WHEN ${other('NEW.key')} IS NOT NULL`, follow)
    this.setTrigger('app_settings_miniapp_changed', `UPDATE ON app_settings WHEN ${other('NEW.key')} IS NOT NULL`, follow)
    this.setTrigger('app_settings_miniapp_removed', `DELETE ON app_settings WHEN ${other('OLD.key')} IS NOT NULL`, `DELETE FROM app_settings WHERE key = ${other('OLD.key')};`)
  }
}
