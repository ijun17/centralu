import type { Os } from '../os/port.js'
import { realOs } from '../os/real.js'
import { environmentValues } from '../os/process-env.js'
import { dataRoot } from '../data-dir.js'
import type { Store } from '../dev-services/store.js'
import { OWNER_MARK } from '../dev-services/strays.js'
import { claudeConfigDir } from '../adapters/claude/lsp-plugins.js'
import type { FolderMoveDeps, FolderPair, MoveNotice, ToolMoveInput, ToolRecords } from './folder-move.js'

/*
 * What each agent tool keeps of a conversation by its folder, measured on 2026-11-29 (docs/plans/assistant-rename.md
 * "The folder move"): Claude Code files it under a folder named after the working folder; OpenCode runs a turn in the
 * folder its db row names; Cursor lists by the folder in its `meta.json`. Codex follows the folder a resume names
 * (`resumeThreadParams`), and Antigravity the one a load names: neither keeps anything that has to move.
 */

/** Where a file goes while it is copied, beside its final name: a crash leaves it to be written over */
const MOVING = '.centralu-moving'

/** Claude Code's folder name for a working folder: every character that is not a letter or digit made '-' (2.1.296) */
export const claudeKey = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-')

/** Past this length Claude Code shortens the name with a hash of its own, which is not worked out here */
const CLAUDE_KEY_MAX = 200

/** Claude Code: every file under the old folder's key folder goes to the new one's, copied, checked, then deleted */
export function claudeRecords(os: Os, configDir: string): ToolRecords {
  const { join } = os.paths.path
  const keyDirs = (f: FolderPair) => ({ from: join(configDir, 'projects', claudeKey(f.from)), to: join(configDir, 'projects', claudeKey(f.to)) })
  return {
    name: 'Claude Code',
    plan: async ({ folders }) => {
      const lines: string[] = []
      for (const f of folders) {
        if (claudeKey(f.from).length > CLAUDE_KEY_MAX || claudeKey(f.to).length > CLAUDE_KEY_MAX) {
          return { lines, blocked: `the folder ${f.from} has a name too long to find its conversations by` }
        }
        const dirs = keyDirs(f)
        const files = filesUnder(os, dirs.from)
        if (files.length > 0) lines.push(`${files.length} file(s) from ${dirs.from} to ${dirs.to}`)
      }
      return { lines, blocked: null }
    },
    run: async ({ folders }, notice) => {
      for (const f of folders) {
        const dirs = keyDirs(f)
        for (const rel of filesUnder(os, dirs.from)) {
          if (rel.endsWith(MOVING)) {
            os.files.unlinkSync(join(dirs.from, rel))
            continue
          }
          const moved = moveFile(os, join(dirs.from, rel), join(dirs.to, rel))
          if (moved === 'diverged') notice(divergedNotice(join(dirs.from, rel), join(dirs.to, rel)))
        }
        removeEmptyFolders(os, dirs.from)
      }
    },
  }
}

function divergedNotice(kept: string, beside: string): MoveNotice {
  return {
    body: `Moving the Assistant’s folder, Centralu found two copies of a Claude Code record that differ, so it kept both: ${kept} and ${beside}.`,
    key: `folder-move:diverged:${kept}`,
  }
}

/** The files under `root`, relative to it; none when it is not there */
function filesUnder(os: Os, root: string): string[] {
  if (!(os.files.statSync(root, { throwIfNoEntry: false })?.isDirectory() ?? false)) return []
  return os.files
    .readdirSync(root, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile())
    .map((e) => os.paths.path.relative(root, os.paths.path.join(e.parentPath, e.name)))
    .sort()
}

function removeEmptyFolders(os: Os, root: string): void {
  if (!(os.files.statSync(root, { throwIfNoEntry: false })?.isDirectory() ?? false)) return
  for (const name of os.files.readdirSync(root)) {
    const p = os.paths.path.join(root, name)
    if (os.files.statSync(p).isDirectory()) removeEmptyFolders(os, p)
  }
  if (os.files.readdirSync(root).length === 0) os.files.rmdirSync(root)
}

/**
 * One file to its new place (docs/plans/assistant-rename.md "The folder move"). With a copy already there: the same bytes
 * leave the new one; one that the other starts with (a run appended to one copy) leaves the longer; any other difference
 * leaves both, and the person is told (`diverged`)
 */
export function moveFile(os: Os, from: string, to: string): 'moved' | 'same' | 'longer kept' | 'diverged' | 'gone' {
  if (!os.files.existsSync(from)) return 'gone'
  if (os.files.existsSync(to)) {
    const c = compareFiles(os, from, to)
    if (c === 'differ') return 'diverged'
    if (c === 'longer') copyChecked(os, from, to)
    os.files.unlinkSync(from)
    return c === 'same' ? 'same' : 'longer kept'
  }
  copyChecked(os, from, to)
  os.files.unlinkSync(from)
  return 'moved'
}

/** Copies under a name of its own, flushes it, checks it byte for byte, then gives it its name */
function copyChecked(os: Os, from: string, to: string): void {
  const { dirname } = os.paths.path
  os.files.mkdirSync(dirname(to), { recursive: true })
  const tmp = to + MOVING
  os.files.copyFileSync(from, tmp)
  const fd = os.files.openSync(tmp, 'r+')
  try {
    os.files.fsyncSync(fd)
  } finally {
    os.files.closeSync(fd)
  }
  if (compareFiles(os, from, tmp) !== 'same') throw new Error(`the copy of ${from} does not match it`)
  os.files.renameSync(tmp, to)
  os.files.fsyncDirSync(dirname(to))
}

/** `same`; `longer`: `a` is `b` and more; `shorter`: `b` is `a` and more; `differ`. Read a block at a time */
function compareFiles(os: Os, a: string, b: string): 'same' | 'longer' | 'shorter' | 'differ' {
  const fa = os.files.openSync(a, 'r')
  const fb = os.files.openSync(b, 'r')
  try {
    const ba = new Uint8Array(1 << 16)
    const bb = new Uint8Array(1 << 16)
    for (let pos = 0; ; pos += ba.length) {
      const na = readFull(os, fa, ba, pos)
      const nb = readFull(os, fb, bb, pos)
      for (let i = 0; i < Math.min(na, nb); i++) if (ba[i] !== bb[i]) return 'differ'
      // A block short of full is the file's end
      if (na !== nb) return na > nb ? 'longer' : 'shorter'
      if (na < ba.length) return 'same'
    }
  } finally {
    os.files.closeSync(fa)
    os.files.closeSync(fb)
  }
}

/** Reads until `buf` is full or the file ends; how many bytes it holds */
function readFull(os: Os, fd: number, buf: Uint8Array, pos: number): number {
  let n = 0
  while (n < buf.length) {
    const got = os.files.readSync(fd, buf, n, buf.length - n, pos + n)
    if (got === 0) break
    n += got
  }
  return n
}

/** The part of `path` under `root`, or null when it is not there; on Windows without regard to case */
function under(os: Os, root: string, path: string): string | null {
  return os.paths.inside(root, path) ? path.slice(root.length) : null
}

/** Cursor: the folder in each conversation's `meta.json` (`~/.cursor/acp-sessions/<id>/`), which its listing filters by */
export function cursorRecords(os: Os, home: string): ToolRecords {
  const { join } = os.paths.path
  const root = join(home, '.cursor', 'acp-sessions')
  const moves = (prefixes: readonly FolderPair[]) => {
    const out: { file: string; meta: Record<string, unknown>; cwd: string }[] = []
    if (!os.files.existsSync(root)) return out
    for (const id of os.files.readdirSync(root)) {
      const file = join(root, id, 'meta.json')
      const meta = readJsonObject(os, file)
      const cwd = meta?.cwd
      if (meta === null || typeof cwd !== 'string') continue
      for (const p of prefixes) {
        const rest = under(os, p.from, cwd)
        if (rest !== null) out.push({ file, meta, cwd: p.to + rest })
      }
    }
    return out
  }
  return {
    name: 'Cursor',
    plan: async ({ prefixes }) => {
      const n = moves(prefixes).length
      return { lines: n > 0 ? [`${n} conversation folder(s) in ${root}`] : [], blocked: null }
    },
    run: async ({ prefixes }) => {
      for (const m of moves(prefixes)) writeChecked(os, m.file, `${JSON.stringify({ ...m.meta, cwd: m.cwd })}\n`)
    },
  }
}

function readJsonObject(os: Os, file: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(os.files.readFileSync(file, 'utf8'))
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Writes beside the file, flushes, reads it back, then puts it in place */
function writeChecked(os: Os, file: string, text: string): void {
  const tmp = file + MOVING
  const fd = os.files.openSync(tmp, 'w')
  try {
    os.files.writeSync(fd, text)
    os.files.fsyncSync(fd)
  } finally {
    os.files.closeSync(fd)
  }
  if (os.files.readFileSync(tmp, 'utf8') !== text) throw new Error(`${tmp} does not read back as written`)
  os.files.renameSync(tmp, file)
}

/** Where OpenCode keeps its db: `$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode`, Windows too (1.19.4) */
export function openCodeDb(os: Os): string {
  const { join } = os.paths.path
  return join(os.env.get('XDG_DATA_HOME') || join(os.env.home, '.local', 'share'), 'opencode', 'opencode.db')
}

/**
 * OpenCode: `session.directory` in its db, the folder a turn runs in whatever folder the load names (measured 1.19.4).
 * Written only while no OpenCode of the person's runs (`running`), which could hold a session open and write its row back
 */
export function openCodeRecords(os: Os, db: string, running: () => Promise<boolean>): ToolRecords {
  // OpenCode writes a Windows path with '/' (`C:/Users/…`)
  const form = (p: string) => (os.paths.path.sep === '\\' ? p.replaceAll('\\', '/') : p)
  const WHERE = `directory = ? OR substr(directory, 1, length(?) + 1) = ? || '/'`
  const count = (prefixes: readonly FolderPair[]): number | 'no column' => {
    if (!os.files.existsSync(db)) return 0
    const conn = os.sqlite.open(db, { readonly: true, fileMustExist: true, timeout: 5000 })
    try {
      const cols = conn.prepare<[], { name: string }>(`SELECT name FROM pragma_table_info('session')`).all()
      if (cols.length === 0) return 0
      if (!cols.some((c) => c.name === 'directory')) return 'no column'
      let n = 0
      for (const p of prefixes) n += conn.prepare<string[], { n: number }>(`SELECT count(*) AS n FROM session WHERE ${WHERE}`).get(form(p.from), form(p.from), form(p.from))?.n ?? 0
      return n
    } finally {
      conn.close()
    }
  }
  return {
    name: 'OpenCode',
    plan: async ({ prefixes }) => {
      const n = count(prefixes)
      if (n === 'no column') return { lines: [], blocked: `its db (${db}) has no session folders where this Centralu looks for them` }
      if (n === 0) return { lines: [], blocked: null }
      const lines = [`${n} conversation(s) in ${db}`]
      return { lines, blocked: (await running()) ? 'close OpenCode to finish the folder move' : null }
    },
    run: async ({ prefixes }) => {
      if (count(prefixes) === 0) return
      const conn = os.sqlite.open(db, { fileMustExist: true, timeout: 5000 })
      try {
        conn.transaction(() => {
          for (const p of prefixes) {
            const [from, to] = [form(p.from), form(p.to)]
            conn.prepare(`UPDATE session SET directory = ? || substr(directory, length(?) + 1) WHERE ${WHERE}`).run(to, from, from, from, from)
          }
        })()
      } finally {
        conn.close()
      }
      if (count(prefixes) !== 0) throw new Error(`OpenCode's db (${db}) still names the old folders`)
    },
  }
}

/**
 * Whether an OpenCode runs that this host did not start: `tasklist` on Windows, `ps` elsewhere. One carrying this data
 * folder's owner mark (`dev-services/strays.ts`) is this host's leftover; on Windows no mark can be read, so every one counts
 */
export async function openCodeRunning(os: Os, ownMark: string | undefined, marksOf: (pids: number[]) => Promise<Map<number, string>>): Promise<boolean> {
  const windows = os.paths.path.sep === '\\'
  const res = windows
    ? await os.processes.run('tasklist', ['/FO', 'CSV', '/NH'], { timeoutMs: 15_000 })
    : await os.processes.run('ps', ['-A', '-o', 'pid=,comm='], { timeoutMs: 15_000 })
  if (res.code !== 0) throw new Error(`${windows ? 'tasklist' : 'ps'} could not list the processes (exit ${res.code})`)
  const pids: number[] = []
  for (const line of res.stdout.toString('utf8').split(/\r?\n/)) {
    const m = windows ? /^"([^"]+)","(\d+)"/.exec(line) : /^\s*(\d+)\s+(.+)$/.exec(line)
    if (!m) continue
    const [name, pid] = windows ? [m[1]!, Number(m[2])] : [m[2]!, Number(m[1])]
    if (/^opencode(-[a-z]+)?(\.exe)?$/i.test(os.paths.path.basename(name.trim()))) pids.push(pid)
  }
  if (pids.length === 0) return false
  if (windows || ownMark === undefined) return true
  const marks = await marksOf(pids)
  return pids.some((pid) => marks.get(pid) !== ownMark)
}

/** The move as the host runs it: this data folder, the person's own tool stores, the host's log */
export function assistantFolderMove(store: Store, os: Os = realOs()): FolderMoveDeps {
  const sep = os.paths.path.sep
  const mark = os.env.get(OWNER_MARK)
  return {
    os,
    dataDir: dataRoot(),
    store: { foldersUnder: (root) => store.sessions.foldersUnder(root, sep), moveFolders: (p) => store.sessions.moveFolders(p, sep) },
    tools: [
      claudeRecords(os, claudeConfigDir()),
      cursorRecords(os, os.env.home),
      openCodeRecords(os, openCodeDb(os), () => openCodeRunning(os, mark, (pids) => environmentValues(OWNER_MARK, pids))),
    ],
    log: (line) => console.error(line),
  }
}
