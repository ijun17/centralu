import { errorMessage } from '@cc/protocol'
import { isObj, tryParseJson } from '../kernel/json-value.js'
import { errnoCode } from '../os/errors.js'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import { hasPs } from '../os.js'
import { realOs } from '../os/real.js'
import { writeFileWhole } from '../os/write-file-whole.js'
import type { SayStoreWork } from './store/store-work.js'

export type LockResult =
  | { ok: true; release: () => void; sayWork: SayStoreWork; sayPort: (port: number) => void }
  | { ok: false; heldByPid: number | null; holder: Holder | null; lockPath: string }

export const OWNERSHIP_FILE = 'host-ownership.sqlite'

const held = new Set<Database.Database>()

export type HolderDescription = { by?: 'app' | 'keeper' | 'serve'; from?: { hub?: string; ssh?: string } }

export type Holder = { pid: number; started: string | null; at?: number } & HolderDescription

export function processStartTime(pid: number): string | null {
  if (!hasPs()) return null
  try {
    const r = realOs().processes.runSync('ps', ['-o', 'lstart=', '-p', String(pid)], { timeoutMs: 2000, env: { ...process.env, LC_ALL: 'C' } })
    return (r.code === 0 ? r.stdout.trim() : '') || null
  } catch {
    return null
  }
}

const NAME_RE = /^[A-Za-z0-9._:-]{1,64}$/

function parseHolder(raw: string): Holder {
  const text = raw.trim()
  const v = tryParseJson(text)
  if (!isObj(v)) return { pid: NaN, started: null }
  const holder: Holder = {
    pid: typeof v.pid === 'number' ? v.pid : NaN,
    started: typeof v.started === 'string' ? v.started : null,
  }
  if (typeof v.at === 'number' && Number.isFinite(v.at)) holder.at = v.at
  if (v.by === 'app' || v.by === 'keeper' || v.by === 'serve') holder.by = v.by
  const f = isObj(v.from) ? v.from : {}
  const from = {
    ...(typeof f.hub === 'string' && NAME_RE.test(f.hub) ? { hub: f.hub } : {}),
    ...(typeof f.ssh === 'string' && NAME_RE.test(f.ssh) ? { ssh: f.ssh } : {}),
  }
  if (from.hub || from.ssh) holder.from = from
  return holder
}

export function acquireInstanceLock(
  dbPath: string,
  startOf: (pid: number) => string | null = processStartTime,
  describe: HolderDescription = {},
  now: () => number = Date.now,
): LockResult {
  if (dbPath === ':memory:') return { ok: true, release: () => {}, sayWork: () => {}, sayPort: () => {} }

  const lockPath = join(dirname(dbPath), 'host.lock')
  const readHolder = (): Holder | null => {
    try {
      return parseHolder(readFileSync(lockPath, 'utf8'))
    } catch {
      return null
    }
  }

  const owner = takeOwnership(join(dirname(dbPath), OWNERSHIP_FILE))
  if (!owner) {
    const holder = readHolder()
    const pid = holder && Number.isInteger(holder.pid) && holder.pid > 0 ? holder.pid : null
    return { ok: false, heldByPid: pid, holder: holder && pid !== null ? holder : null, lockPath }
  }

  const own: Holder = { pid: process.pid, started: startOf(process.pid), at: now() }
  if (describe.by) own.by = describe.by
  if (describe.from && (describe.from.hub || describe.from.ssh)) own.from = describe.from
  writeFileSync(lockPath, JSON.stringify(own))
  const say = (what: object, failed: string) => {
    try {
      writeFileWhole(realOs().files, lockPath, JSON.stringify({ ...own, ...what }))
    } catch (err) {
      console.error(`[agent-host] host.lock could not ${failed}: ${errorMessage(err)}`)
    }
  }
  let released = false
  return {
    ok: true,
    sayWork: (work) => (work ? say({ store: work }, 'say what the host does to its store') : say({}, 'be put back')),
    sayPort: (port) => say({ port }, 'say the port the host listens on'),
    release: () => {
      if (released) return
      released = true
      try {
        if (parseHolder(readFileSync(lockPath, 'utf8')).pid === process.pid) unlinkSync(lockPath)
      } catch {}
      giveUp(owner)
    },
  }
}

function takeOwnership(path: string): Database.Database | null {
  const db = new Database(path, { timeout: 0 })
  try {
    db.pragma('journal_mode = DELETE')
    db.exec('BEGIN EXCLUSIVE')
  } catch (err) {
    db.close()
    const code = errnoCode(err)
    if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED') return null
    throw Object.assign(new Error(`Cannot check who owns this data folder (${path}): ${errorMessage(err)}`), { cause: err })
  }
  held.add(db)
  return db
}

function giveUp(db: Database.Database): void {
  held.delete(db)
  try {
    db.close()
  } catch {}
}

export function lockConflictMessage(holder: Holder | number | null, lockPath: string, refusedServe: string | null = null): string {
  const h: Holder | null = typeof holder === 'number' ? { pid: holder, started: null } : holder
  const since = typeof h?.at === 'number' ? `, since ${new Date(h.at).toISOString().replace(/\.\d{3}Z$/, 'Z')}` : ''
  return [
    `[agent-host] Another Centralu is already using this data: ${holderName(h)} (pid ${h?.pid ?? 'unknown'}${since}).`,
    '  Two hosts on the same folder will desync session lists.',
    `  ${holderAdvice(h, refusedServe)}`,
    `  Lock file: ${lockPath}`,
  ].join('\n')
}

function holderName(h: Holder | null): string {
  if (h?.by === 'serve') {
    const link = h.from?.hub ? ` for the link from ${h.from.hub}` : ''
    const ssh = h.from?.ssh ? ` (asked for over ssh from ${h.from.ssh})` : ''
    return `the host \`centralu serve\` runs${link}${ssh}`
  }
  if (h?.by === 'app') return 'the host of the Centralu window on this computer'
  if (h?.by === 'keeper') return "the host Centralu's keeper runs on this computer"
  return 'another host'
}

function holderAdvice(h: Holder | null, refusedServe: string | null): string {
  if (h?.by === 'serve') {
    const link = h.from?.hub ? `the link from ${h.from.hub}` : 'a hub linked to this computer'
    if (refusedServe !== null) {
      return `That \`centralu serve\` is Centralu ${refusedServe}, older than this window works with. Update Centralu there (Update on the hub it is linked to, or \`npm i -g centralu\`), or run \`centralu serve --stop\` here: ${link} loses this computer until it reconnects.`
    }
    return `A Centralu window of this version or later uses that host instead of starting its own. To free the folder, run \`centralu serve --stop\` here: ${link} loses this computer until it reconnects.`
  }
  if (h?.by === 'keeper') return 'Quit Centralu completely first, or use pnpm app:dev while developing (it uses a separate data folder).'
  return 'Close the running window first, or use pnpm app:dev while developing (it uses a separate data folder).'
}
