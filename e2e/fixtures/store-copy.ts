import { copyFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve, isAbsolute } from 'node:path'
import { DATA_DIR } from '@cc/protocol'
import { Store } from '../../packages/agent-host/src/dev-services/store.js'
import { PERSON } from '../../packages/agent-host/src/kernel/address.js'

export type StoreRun = {
  longSessionId: string
  sessions: { id: string; lastSeq: number }[]
  gridSessionIds: string[]
  projects: { id: string; name: string; path: string }[]
  mailRoots: string[]
}

export class CopyStore extends Store {
  get sql() {
    return this.db
  }
}

export function withCopy<T>(dbPath: string, f: (copy: CopyStore) => T): T {
  const copy = new CopyStore(dbPath)
  try {
    return f(copy)
  } finally {
    copy.close()
  }
}

function insideRealDataFolder(file: string): boolean {
  const fold = (p: string) => (process.platform === 'linux' ? p : p.toLowerCase())
  return [join(homedir(), DATA_DIR), process.env.CC_DATA_DIR]
    .filter((d): d is string => !!d && existsSync(d))
    .some((d) => {
      const rel = relative(fold(realpathSync.native(d)), fold(realpathSync.native(file)))
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
    })
}

export function copyStore(from: string, dataDir: string): string {
  const src = resolve(from)
  if (!existsSync(join(src, 'store.db'))) throw new Error(`--store ${from}: no store.db in it`)
  const files = ['store.db', 'store.db-wal', 'store.db-shm'].filter((name) => existsSync(join(src, name)))
  if (files.some((name) => insideRealDataFolder(join(src, name)))) throw new Error(`--store ${from} is, or leads to, the real data folder; copy the store out first`)
  mkdirSync(dataDir, { recursive: true })
  const db = join(dataDir, 'store.db')
  for (const name of files) copyFileSync(join(src, name), join(dataDir, name))
  new Store(db).close()
  return db
}

export type Scrubbed = Record<string, number>

export type StoreCounts = { store: 'copy'; dbBytes: number; sessions: number; shownSessions?: number; projects: number; gridPanels: number; mailChains: number; scrubbed: Scrubbed }

const ACTING_SETTINGS = `key LIKE 'compact\\_then:%' ESCAPE '\\' OR key LIKE 'compact\\_notes:%' ESCAPE '\\' OR key LIKE 'links.%'
  OR key IN ('mail_hubs', 'remote_agents', 'hub.pendingProjectDeletes', 'hub.pendingSessionMarks', 'apps.adoptedUserApps')`

const OFF_SWITCHES = ['updates.auto', 'updates.autoApply', 'agents.autoApplyVersions']

export function scrubStore(dbPath: string): Scrubbed {
  return withCopy(dbPath, ({ sql: db }) => {
    const scrubbed: Scrubbed = {}
    const run = (what: string, sql: string, ...params: unknown[]) => (scrubbed[what] = db.prepare(sql).run(...params).changes)
    const now = Date.now()
    db.transaction(() => {
      run('linked_machines', `DELETE FROM linked_machines`)
      run('machine_headers', `DELETE FROM machine_headers`)
      run('machine_ask_consents', `DELETE FROM machine_ask_consents`)
      run('grid_layout', `DELETE FROM grid_layout WHERE kind = 'app' OR remote_session_id IS NOT NULL OR remote_app_id IS NOT NULL OR app_machine IS NOT NULL`)
      run('mail_recipients', `UPDATE mail_recipients SET released_at = ? WHERE released_at IS NULL AND recipient <> ?`, now, PERSON)
      run('app_settings mail_stopped', `INSERT INTO app_settings (key, value) SELECT 'mail_stopped:' || id, ? FROM sessions WHERE true ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(Number.MAX_SAFE_INTEGER))
      run('sessions.interruption', `UPDATE sessions SET interruption = json_remove(interruption, '$.autoContinue') WHERE json_valid(interruption) AND json_type(interruption, '$.autoContinue') IS NOT NULL`)
      run('sessions.worktree_base', `UPDATE sessions SET worktree_base = NULL WHERE worktree_base IS NOT NULL`)
      run('projects.trusted', `UPDATE projects SET trusted = 0 WHERE trusted <> 0`)
      run('app_permissions', `DELETE FROM app_permissions`)
      run('approval_rules', `DELETE FROM approval_rules`)
      run('app_settings', `DELETE FROM app_settings WHERE ${ACTING_SETTINGS}`)
      const off = db.prepare(`INSERT INTO app_settings (key, value) VALUES (?, 'false') ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      scrubbed['app_settings switches'] = OFF_SWITCHES.reduce((n, key) => n + off.run(key).changes, 0)
    })()
    return scrubbed
  })
}

export function ownProject(dbPath: string, path: string): { id: string; path: string } {
  mkdirSync(path, { recursive: true })
  const project = { id: 'perf-board-project', path, name: 'perf-board' }
  withCopy(dbPath, (copy) => copy.projects.addProject(project))
  return project
}

export function storeRun(dbPath: string): StoreRun {
  return withCopy(dbPath, (store) => {
    const sessions = store.sql
      .prepare<[], { id: string; rows: number; lastSeq: number }>(
        `SELECT s.id, COUNT(m.seq) AS rows, COALESCE(MAX(m.seq), 0) AS lastSeq FROM sessions s LEFT JOIN messages m ON m.session_id = s.id
          WHERE s.deleted_at IS NULL AND s.project_id IS NOT NULL AND s.parent_session_id IS NULL AND s.is_assistant = 0
          GROUP BY s.id ORDER BY rows DESC`,
      )
      .all()
    if (sessions.length === 0) throw new Error(`${dbPath} holds no session the sidebar lists`)
    const gridSessionIds = store.grid.listGridView().flatMap((p) => (p.kind === 'session' ? [p.sessionId] : []))
    const projects = store.projects.listProjects().map((p) => ({ id: p.id, name: p.name, path: p.path }))
    const mail = store.mailbox.messages.search({ party: PERSON })
    const mailRoots = [...new Set(mail.map((m) => m.rootId))]
    return { longSessionId: sessions[0]!.id, sessions: sessions.map(({ id, lastSeq }) => ({ id, lastSeq })), gridSessionIds, projects, mailRoots }
  })
}
