import type { Os } from '../../os/port.js'
import type { FolderPair, ToolRecords } from '../folder-records.js'

/** Where OpenCode keeps its db: `$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode`, Windows too (1.19.4) */
export function openCodeDb(os: Os): string {
  const join = (...parts: string[]) => os.paths.path.join(...parts)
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
    const m = windows ? /^"(?<name>[^"]+)","(?<pid>\d+)"/.exec(line) : /^\s*(?<pid>\d+)\s+(?<name>.+)$/.exec(line)
    const name = m?.groups?.name
    const pid = Number(m?.groups?.pid)
    if (name === undefined || !Number.isInteger(pid)) continue
    if (/^opencode(-[a-z]+)?(\.exe)?$/i.test(os.paths.path.basename(name.trim()))) pids.push(pid)
  }
  if (pids.length === 0) return false
  if (windows || ownMark === undefined) return true
  const marks = await marksOf(pids)
  return pids.some((pid) => marks.get(pid) !== ownMark)
}

