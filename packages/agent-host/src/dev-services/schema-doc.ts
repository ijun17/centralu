import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Store } from './store.js'

type SchemaColumn = {
  name: string
  type: string
  notNull: boolean
  defaultValue: string | null
  pk: number
  addedIn: string
}

type SchemaForeignKey = { from: string; table: string; to: string; onDelete: string }

type SchemaIndex = { name: string; unique: boolean; columns: string[] }

type SchemaTable = {
  name: string
  virtual: boolean
  addedIn: string
  columns: SchemaColumn[]
  foreignKeys: SchemaForeignKey[]
  indexes: SchemaIndex[]
  triggers: string[]
}

export type Schema = { version: number; tables: SchemaTable[] }

type Db = Database.Database

class SchemaStore extends Store {
  get database(): Db {
    return this.db
  }

  static probe(db: Db): SchemaStore {
    const bare: unknown = Object.create(SchemaStore.prototype)
    if (!(bare instanceof SchemaStore)) throw new Error('A probe made from the store is not a store')
    return Object.assign(bare, { db, dbPath: ':memory:', migrationsRun: 0 })
  }

  stepsToReplay(): { to: number; run: () => void }[] {
    return this.migrationSteps()
  }

  recordMinReader(version: number): void {
    this.writeMinReader(version)
  }
}

const SCHEMA_SQL = fileURLToPath(new URL('../../../protocol/src/schema/schema.sql', import.meta.url))

function isInternal(name: string, virtualNames: string[]): boolean {
  return name.startsWith('sqlite_') || virtualNames.some((v) => name.startsWith(`${v}_`))
}

function tableNames(db: Db): { name: string; virtual: boolean }[] {
  const rows = db
    .prepare<unknown[], { name: string; sql: string | null }>(`SELECT name, sql FROM sqlite_schema WHERE type = 'table' ORDER BY name`)
    .all()
  const virtualNames = rows.filter((r) => /^CREATE VIRTUAL TABLE/i.test(r.sql ?? '')).map((r) => r.name)
  return rows
    .filter((r) => !isInternal(r.name, virtualNames))
    .map((r) => ({ name: r.name, virtual: virtualNames.includes(r.name) }))
}

function columnsOf(db: Db, table: string): Omit<SchemaColumn, 'addedIn'>[] {
  const rows = db.prepare<unknown[], {
    name: string
    type: string
    notnull: number
    dflt_value: string | null
    pk: number
  }>(`SELECT * FROM pragma_table_info(?) ORDER BY cid`).all(table)
  return rows.map((r) => ({ name: r.name, type: r.type, notNull: r.notnull === 1, defaultValue: r.dflt_value, pk: r.pk }))
}

function foreignKeysOf(db: Db, table: string): SchemaForeignKey[] {
  const rows = db.prepare<unknown[], {
    table: string
    from: string
    to: string | null
    on_delete: string
  }>(`SELECT * FROM pragma_foreign_key_list(?) ORDER BY id, seq`).all(table)
  return rows.map((r) => ({ from: r.from, table: r.table, to: r.to ?? '(primary key)', onDelete: r.on_delete }))
}

function indexesOf(db: Db, table: string): SchemaIndex[] {
  const rows = db
    .prepare<unknown[], { name: string; uq: number }>(`SELECT name, "unique" AS uq FROM pragma_index_list(?) WHERE origin = 'c' ORDER BY name`)
    .all(table)
  return rows.map((r) => ({
    name: r.name,
    unique: r.uq === 1,
    columns: db.prepare<unknown[], { name: string | null }>(`SELECT name FROM pragma_index_info(?) ORDER BY seqno`).all(r.name).map(
      (c) => c.name ?? '(expression)',
    ),
  }))
}

function triggersOf(db: Db, table: string): string[] {
  return db.prepare<unknown[], { name: string }>(`SELECT name FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ? ORDER BY name`).all(table).map((r) => r.name)
}

function shape(db: Db): Map<string, string[]> {
  return new Map(tableNames(db).map((t) => [t.name, columnsOf(db, t.name).map((c) => c.name)]))
}

function provenance(): { tables: Map<string, string>; columns: Map<string, string>; final: Map<string, string[]> } {
  const db = new Database(':memory:')
  try {
    db.pragma('foreign_keys = ON')
    const probe = SchemaStore.probe(db)
    const tables = new Map<string, string>()
    const columns = new Map<string, string>()
    const note = (label: string) => {
      for (const [table, cols] of shape(db)) {
        if (!tables.has(table)) tables.set(table, label)
        for (const c of cols) if (!columns.has(`${table}.${c}`)) columns.set(`${table}.${c}`, label)
      }
    }
    db.exec(readFileSync(SCHEMA_SQL, 'utf8'))
    note('schema.sql')
    probe.recordMinReader(0)
    note('the migration runner')
    for (const step of probe.stepsToReplay()) {
      step.run()
      note(`v${step.to}`)
    }
    return { tables, columns, final: shape(db) }
  } finally {
    db.close()
  }
}

export function readSchema(): Schema {
  const store = new SchemaStore(':memory:')
  try {
    const db = store.database
    const history = provenance()
    const tables = tableNames(db).map(({ name, virtual }): SchemaTable => ({
      name,
      virtual,
      addedIn: history.tables.get(name) ?? '?',
      columns: columnsOf(db, name).map((c) => ({ ...c, addedIn: history.columns.get(`${name}.${c.name}`) ?? '?' })),
      foreignKeys: foreignKeysOf(db, name),
      indexes: indexesOf(db, name),
      triggers: triggersOf(db, name),
    }))
    const real = JSON.stringify(tables.map((t) => [t.name, t.columns.map((c) => c.name)]))
    const replayed = JSON.stringify([...history.final].sort(([a], [b]) => (a < b ? -1 : 1)))
    if (real !== replayed) {
      throw new Error(`schema-doc: replaying the steps gave a different schema than the Store\n real: ${real}\n replay: ${replayed}`)
    }
    return { version: store.schemaVersion, tables }
  } finally {
    store.close()
  }
}

const cell = (s: string) => s.replace(/\|/g, '\\|')

const erType = (t: string) => (t === '' ? 'ANY' : t.replace(/[^A-Za-z0-9_]/g, '_'))

function erDiagram(schema: Schema): string[] {
  const out = ['```mermaid', 'erDiagram']
  for (const t of schema.tables) {
    for (const fk of t.foreignKeys) {
      const col = t.columns.find((c) => c.name === fk.from)
      const parent = col && (col.notNull || col.pk > 0) ? '||' : '|o'
      out.push(`  ${fk.table} ${parent}--o{ ${t.name} : "${fk.from}"`)
    }
  }
  for (const t of schema.tables) {
    out.push(`  ${t.name} {`)
    for (const c of t.columns) {
      const keys = [c.pk > 0 ? 'PK' : '', t.foreignKeys.some((f) => f.from === c.name) ? 'FK' : ''].filter(Boolean).join(', ')
      out.push(`    ${erType(c.type)} ${c.name}${keys ? ` ${keys}` : ''}`)
    }
    out.push('  }')
  }
  out.push('```')
  return out
}

function tableSection(t: SchemaTable): string[] {
  const out = [`### \`${t.name}\``, '']
  out.push(`${t.virtual ? 'Virtual table. ' : ''}Added in ${t.addedIn}.`, '')
  out.push('| Column | Type | Null | Default | Key | Added in |', '|---|---|---|---|---|---|')
  for (const c of t.columns) {
    const fk = t.foreignKeys.find((f) => f.from === c.name)
    const key = [
      c.pk > 0 ? (t.columns.filter((x) => x.pk > 0).length > 1 ? `PK ${c.pk}` : 'PK') : '',
      fk ? `FK → \`${fk.table}.${fk.to}\` (${fk.onDelete.toLowerCase()})` : '',
    ]
      .filter(Boolean)
      .join(', ')
    out.push(
      `| \`${c.name}\` | ${c.type || '—'} | ${c.notNull ? 'no' : 'yes'} | ${c.defaultValue === null ? '' : `\`${cell(c.defaultValue)}\``} | ${key} | ${c.addedIn} |`,
    )
  }
  if (t.indexes.length > 0) {
    out.push('', 'Indexes:', '')
    for (const i of t.indexes) out.push(`- \`${i.name}\`${i.unique ? ' (unique)' : ''}: ${i.columns.map((c) => `\`${c}\``).join(', ')}`)
  }
  if (t.triggers.length > 0) out.push('', `Triggers: ${t.triggers.map((name) => `\`${name}\``).join(', ')}`)
  out.push('')
  return out
}

export function renderSchemaDoc(schema: Schema = readSchema()): string {
  const lines = [
    '<!-- Generated by `pnpm docs:schema` (packages/agent-host/scripts/schema-doc.mts). Do not edit by hand. -->',
    '',
    '# Store schema',
    '',
    `The tables of the host's store (\`store.db\`) at schema version ${schema.version}, as a new store has them once`,
    'schema.sql and every migration step have run. Generated from a real `Store`',
    '(`packages/agent-host/src/dev-services/schema-doc.ts`); a test fails when this file and the migrations disagree.',
    '',
    'What the tables mean is in [the domain model](../domain-model.md).',
    'How a migration may change them is in [compatibility.md](../compatibility.md#the-store).',
    '',
    '"Added in" is the first step that gives a new store the table or column: `schema.sql`, the migration runner',
    '(its own bookkeeping, before any step), or the migration step `v<N>`. A column that a step added to older stores',
    'and schema.sql now creates for new ones reads `schema.sql`.',
    'Only foreign keys the schema declares are drawn, not references kept by convention (such as',
    '`approval_rules.session_id`).',
    '',
    '## Diagram',
    '',
    ...erDiagram(schema),
    '',
    '## Tables',
    '',
    ...schema.tables.flatMap(tableSection),
  ]
  return `${lines.join('\n').trimEnd()}\n`
}
