import { copyFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve, isAbsolute } from 'node:path'
import { DATA_DIR } from '@cc/protocol'
import { Store } from '../../packages/agent-host/src/dev-services/store.js'
import { PERSON } from '../../packages/agent-host/src/kernel/address.js'

/**
 * A copy of a real store for perf-memory's `--store` (#2792 step C): what the window costs on the person's own sessions,
 * mail and grid rather than a seeded shape. The folder given is only read; the copy goes into the run's own data folder,
 * is scrubbed of everything that makes a host act outward (`scrubStore`), and goes with that folder at the end.
 */

/** What the steps read of a store: the seeded store's summary, read from a real one */
export type StoreRun = {
  /** The session with the most rows, which the steps open as the long one */
  longSessionId: string
  sessions: { id: string; lastSeq: number }[]
  gridSessionIds: string[]
  projects: { id: string; name: string; path: string }[]
  /** The person's mail chains, by their latest message, newest first */
  mailRoots: string[]
}

/** The copy, with its own connection for the statements no store method makes: the scrub's, the steps' row counts */
export class CopyStore extends Store {
  get sql() {
    return this.db
  }
}

/** Opens the copy at `dbPath`, runs `f` on it and closes it */
export function withCopy<T>(dbPath: string, f: (copy: CopyStore) => T): T {
  const copy = new CopyStore(dbPath)
  try {
    return f(copy)
  } finally {
    copy.close()
  }
}

/**
 * Never the live store, not even to read: a file whose real path is inside a real data folder (the default one, or
 * the one this shell's `CC_DATA_DIR` names) is refused. Each file is resolved, so a link to the live store.db is too,
 * and compared without case where the disk ignores it (macOS, Windows)
 */
function insideRealDataFolder(file: string): boolean {
  const fold = (p: string) => (process.platform === 'linux' ? p : p.toLowerCase())
  return [join(homedir(), DATA_DIR), process.env.CC_DATA_DIR]
    .filter((d): d is string => !!d && existsSync(d))
    .some((d) => {
      const rel = relative(fold(realpathSync.native(d)), fold(realpathSync.native(file)))
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
    })
}

/** Copies `from`'s store.db, with its WAL if it has one, into `dataDir`; answers the copy's path */
export function copyStore(from: string, dataDir: string): string {
  const src = resolve(from)
  if (!existsSync(join(src, 'store.db'))) throw new Error(`--store ${from}: no store.db in it`)
  const files = ['store.db', 'store.db-wal', 'store.db-shm'].filter((name) => existsSync(join(src, name)))
  if (files.some((name) => insideRealDataFolder(join(src, name)))) throw new Error(`--store ${from} is, or leads to, the real data folder; copy the store out first`)
  mkdirSync(dataDir, { recursive: true })
  const db = join(dataDir, 'store.db')
  for (const name of files) copyFileSync(join(src, name), join(dataDir, name))
  // Opened once by this build's Store, so the copy is at this build's schema before anything reads it
  new Store(db).close()
  return db
}

/** How many rows the scrub changed, by what it stops */
export type Scrubbed = Record<string, number>

/** What a run on a copy reports of it: counts only, nothing of what the store says */
export type StoreCounts = { store: 'copy'; dbBytes: number; sessions: number; shownSessions?: number; projects: number; gridPanels: number; mailChains: number; scrubbed: Scrubbed }

/** App settings a host acts on by itself: a kept compaction step resumes its session, a hub's replay goes to a linked machine */
const ACTING_SETTINGS = `key LIKE 'compact\\_then:%' ESCAPE '\\' OR key LIKE 'compact\\_notes:%' ESCAPE '\\' OR key LIKE 'links.%'
  OR key IN ('mail_hubs', 'remote_agents', 'hub.pendingProjectDeletes', 'hub.pendingSessionMarks', 'apps.adoptedUserApps')`

/** Switches turned off: the update check and install, and a live session's restart on a newer agent CLI */
const OFF_SWITCHES = ['updates.auto', 'updates.autoApply', 'agents.autoApplyVersions']

/**
 * Takes out of the copy everything that would make a host on it act outward, at its start or later, by the sweep of the
 * host's code for #2792 step C; the fence (agent-fence.ts) holds for anything this misses. Read and found inert there:
 * `agent_start_requests`, `mail_watches`, `project_consents` and `mail_turns` (no reader), and the app settings compared
 * only against a live session (`background_tasks:`, `launch_settings:`, `tool_prefix:`, `session_apps:`). Answers how
 * many rows each statement changed
 */
export function scrubStore(dbPath: string): Scrubbed {
  return withCopy(dbPath, ({ sql: db }) => {
    const scrubbed: Scrubbed = {}
    const run = (what: string, sql: string, ...params: unknown[]) => (scrubbed[what] = db.prepare(sql).run(...params).changes)
    const now = Date.now()
    db.transaction(() => {
      // Linked machines: each is an ssh link at start, mirrored rows and mail across (machines/links-registry.ts)
      run('linked_machines', `DELETE FROM linked_machines`)
      run('machine_headers', `DELETE FROM machine_headers`)
      run('machine_ask_consents', `DELETE FROM machine_ask_consents`)
      // A panel of an app starts the app's server in its folder; one of a linked machine's session or app needs the link
      run('grid_layout', `DELETE FROM grid_layout WHERE kind = 'app' OR remote_session_id IS NOT NULL OR remote_app_id IS NOT NULL OR app_machine IS NOT NULL`)
      // Mail a session waits for or owes an answer to wakes it (mail/delivery.ts, mail/reminders.ts): released, which both
      // queries leave out (mail-table.ts WAITING, AWAITING). The person's own rows are read, never delivered, and stay
      run('mail_recipients', `UPDATE mail_recipients SET released_at = ? WHERE released_at IS NULL AND recipient <> ?`, now, PERSON)
      // And whatever arrives meanwhile does not wake a session: each one stopped for good (mail/host-mail.ts `mail_stopped:`)
      run('app_settings mail_stopped', `INSERT INTO app_settings (key, value) SELECT 'mail_stopped:' || id, ? FROM sessions WHERE true ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(Number.MAX_SAFE_INTEGER))
      // A turn stopped by the network or a usage limit continues by itself at start (sessions/turn-continue.ts `restore`)
      run('sessions.interruption', `UPDATE sessions SET interruption = json_remove(interruption, '$.autoContinue') WHERE json_valid(interruption) AND json_type(interruption, '$.autoContinue') IS NOT NULL`)
      // A worktree's merge check runs git, and gh against the network, in the person's repository (merge-checks.ts)
      run('sessions.worktree_base', `UPDATE sessions SET worktree_base = NULL WHERE worktree_base IS NOT NULL`)
      // An app of a trusted project runs with no prompt, in the person's folder; its grants let it call out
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

/**
 * A project of the run's own in the copy, at `path`: what the app view's board is written into (`seedBoardApp`), so
 * nothing goes into a folder of the person's
 */
export function ownProject(dbPath: string, path: string): { id: string; path: string } {
  mkdirSync(path, { recursive: true })
  const project = { id: 'perf-board-project', path, name: 'perf-board' }
  withCopy(dbPath, (copy) => copy.projects.addProject(project))
  return project
}

/** The steps' view of the copy */
export function storeRun(dbPath: string): StoreRun {
  return withCopy(dbPath, (store) => {
    const sessions = store.sql
      .prepare<[], { id: string; rows: number; lastSeq: number }>(
        // The sessions the sidebar lists as rows of their own, which the steps click: not archived or trashed (`deleted_at`),
        // in a project, neither a worker under its parent nor the Assistant
        `SELECT s.id, COUNT(m.seq) AS rows, COALESCE(MAX(m.seq), 0) AS lastSeq FROM sessions s LEFT JOIN messages m ON m.session_id = s.id
          WHERE s.deleted_at IS NULL AND s.project_id IS NOT NULL AND s.parent_session_id IS NULL AND s.is_assistant = 0
          GROUP BY s.id ORDER BY rows DESC`,
      )
      .all()
    if (sessions.length === 0) throw new Error(`${dbPath} holds no session the sidebar lists`)
    const gridSessionIds = store.grid.listGridView().flatMap((p) => (p.kind === 'session' ? [p.sessionId] : []))
    const projects = store.projects.listProjects().map((p) => ({ id: p.id, name: p.name, path: p.path }))
    const mail = store.mailbox.messages.search({ party: PERSON })
    // Newest first already: each chain's first appearance is its latest message
    const mailRoots = [...new Set(mail.map((m) => m.rootId))]
    return { longSessionId: sessions[0]!.id, sessions: sessions.map(({ id, lastSeq }) => ({ id, lastSeq })), gridSessionIds, projects, mailRoots }
  })
}
