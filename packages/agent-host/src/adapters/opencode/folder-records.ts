import { errorMessage } from '@cc/protocol'
import type { Os } from '../../os/port.js'
import type { ToolMoveInput, ToolRecords } from '../folder-records.js'

export function openCodeDb(os: Os): string {
  const join = (...parts: string[]) => os.paths.path.join(...parts)
  return join(os.env.get('XDG_DATA_HOME') || join(os.env.home, '.local', 'share'), 'opencode', 'opencode.db')
}

const FOLDER_COLUMNS = ['directory', 'path'] as const

export function openCodeRecords(os: Os, db: string, running: () => Promise<boolean>): ToolRecords {
  const form = (p: string) => (os.paths.path.sep === '\\' ? p.replaceAll('\\', '/') : p)
  const moves = ({ moved }: ToolMoveInput): { column: string; from: string; to: string; n: number }[] | 'no column' => {
    if (!os.files.existsSync(db)) return []
    const conn = os.sqlite.open(db, { readonly: true, fileMustExist: true, timeout: 5000 })
    try {
      const cols = conn.prepare<[], { name: string }>(`SELECT name FROM pragma_table_info('session')`).all()
      if (cols.length === 0) return []
      if (!cols.some((c) => c.name === 'directory')) return 'no column'
      return FOLDER_COLUMNS.filter((column) => cols.some((c) => c.name === column)).flatMap((column) =>
        conn
          .prepare<[], { value: unknown; n: number }>(`SELECT ${column} AS value, count(*) AS n FROM session GROUP BY ${column}`)
          .all()
          .flatMap(({ value, n }) => {
            const to = typeof value === 'string' ? moved(value) : null
            return to === null || typeof value !== 'string' ? [] : [{ column, from: value, to: form(to), n }]
          }),
      )
    } finally {
      conn.close()
    }
  }
  return {
    name: 'OpenCode',
    plan: async (input) => {
      const found = moves(input)
      if (found === 'no column') return { lines: [], blocked: `its db (${db}) has no session folders where this Centralu looks for them`, waitsAlone: true }
      const n = found.filter((m) => m.column === 'directory').reduce((sum, m) => sum + m.n, 0)
      if (found.length === 0) return { lines: [], blocked: null }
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
          for (const m of found) conn.prepare(`UPDATE session SET ${m.column} = ? WHERE ${m.column} = ?`).run(m.to, m.from)
        }).immediate()
      } finally {
        conn.close()
      }
      const after = moves(input)
      if (after === 'no column' || after.length !== 0) throw new Error(`OpenCode's db (${db}) still names the old folders`)
    },
  }
}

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
