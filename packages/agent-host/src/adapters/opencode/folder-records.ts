import { errorMessage } from '@cc/protocol'
import type { Os } from '../../os/port.js'
import type { ToolMoveInput, ToolRecords } from '../folder-records.js'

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
  /** Each stored folder the move gives a new place, with its new one and how many conversations name it */
  const moves = ({ moved }: ToolMoveInput): { from: string; to: string; n: number }[] | 'no column' => {
    if (!os.files.existsSync(db)) return []
    const conn = os.sqlite.open(db, { readonly: true, fileMustExist: true, timeout: 5000 })
    try {
      const cols = conn.prepare<[], { name: string }>(`SELECT name FROM pragma_table_info('session')`).all()
      if (cols.length === 0) return []
      if (!cols.some((c) => c.name === 'directory')) return 'no column'
      return conn
        .prepare<[], { directory: string; n: number }>(`SELECT directory, count(*) AS n FROM session GROUP BY directory`)
        .all()
        .flatMap(({ directory, n }) => {
          const to = moved(directory)
          return to === null ? [] : [{ from: directory, to: form(to), n }]
        })
    } finally {
      conn.close()
    }
  }
  return {
    name: 'OpenCode',
    plan: async (input) => {
      const found = moves(input)
      // No Centralu build starts OpenCode in these folders, so its records wait alone rather than hold the rest
      if (found === 'no column') return { lines: [], blocked: `its db (${db}) has no session folders where this Centralu looks for them`, waitsAlone: true }
      const n = found.reduce((sum, m) => sum + m.n, 0)
      if (n === 0) return { lines: [], blocked: null }
      const lines = [`${n} conversation(s) in ${db}`]
      const runs = await running().catch((e: unknown) => `could not tell whether OpenCode runs (${errorMessage(e)})`)
      if (typeof runs === 'string') return { lines, blocked: runs, waitsAlone: true }
      return { lines, blocked: runs ? 'close OpenCode to finish the folder move' : null, waitsAlone: true }
    },
    run: async (input) => {
      const found = moves(input)
      if (found === 'no column' || found.length === 0) return
      const conn = os.sqlite.open(db, { fileMustExist: true, timeout: 5000 })
      try {
        conn.transaction(() => {
          for (const m of found) conn.prepare(`UPDATE session SET directory = ? WHERE directory = ?`).run(m.to, m.from)
        })()
      } finally {
        conn.close()
      }
      const after = moves(input)
      if (after === 'no column' || after.length !== 0) throw new Error(`OpenCode's db (${db}) still names the old folders`)
    },
  }
}

/**
 * Whether any OpenCode runs: `tasklist` on Windows, `ps` elsewhere. One the host before this one left running counts too, as
 * it could hold one of these sessions open and write its row back
 */
export async function openCodeRunning(os: Os): Promise<boolean> {
  const windows = os.paths.path.sep === '\\'
  const res = windows
    ? await os.processes.run('tasklist', ['/FO', 'CSV', '/NH'], { timeoutMs: 15_000 })
    : await os.processes.run('ps', ['-A', '-o', 'comm='], { timeoutMs: 15_000 })
  if (res.code !== 0) throw new Error(`${windows ? 'tasklist' : 'ps'} could not list the processes (exit ${res.code})`)
  return res.stdout
    .toString('utf8')
    .split(/\r?\n/)
    .map((line) => (windows ? /^"(?<name>[^"]+)"/.exec(line)?.groups?.name : line.trim()))
    .some((name) => name !== undefined && /^opencode(-[a-z]+)?(\.exe)?$/i.test(os.paths.path.basename(name)))
}
