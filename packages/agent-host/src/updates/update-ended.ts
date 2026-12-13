import { errorMessage } from '@cc/protocol'
import { isObj } from '../kernel/json-value.js'
import type { OsFiles } from '../os/port.js'

export type EndedTerminal = {
  cwd: string
  cols: number
  rows: number
}

export type EndedRun = { cwd: string; command: string }

export type Ended = { terminals: EndedTerminal[]; runs: EndedRun[] }

export const ENDED_MAX_AGE_MS = 10 * 60_000

const MAX_ENTRIES = 100
const MAX_COMMAND = 4000

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null)
const size = (v: unknown, fallback: number): number => (typeof v === 'number' && v >= 2 && v <= 1000 ? Math.floor(v) : fallback)

export function readEnded(o: unknown): Ended {
  const list = (key: 'terminals' | 'runs'): unknown[] => (isObj(o) && Array.isArray(o[key]) ? (o[key] as unknown[]).slice(0, MAX_ENTRIES) : [])
  const terminals: EndedTerminal[] = []
  for (const t of list('terminals')) {
    const cwd = isObj(t) ? text(t.cwd, 4096) : null
    if (isObj(t) && cwd) terminals.push({ cwd, cols: size(t.cols, 80), rows: size(t.rows, 24) })
  }
  const runs: EndedRun[] = []
  for (const r of list('runs')) {
    const cwd = isObj(r) ? text(r.cwd, 4096) : null
    const command = isObj(r) ? text(r.command, MAX_COMMAND) : null
    if (cwd && command) runs.push({ cwd, command })
  }
  return { terminals, runs }
}

export const RUN_RESTARTED_LINE = 'Started again after the update.'

export function restartEnded(
  e: Ended,
  host: {
    projectFolders: ReadonlySet<string>
    terminals: { create(cwd: string, cols: number, rows: number): unknown }
    runs: { run(cwd: string, command: string, cols: number, rows: number, before: string): unknown }
    log(line: string): void
  },
  os: { files: Pick<OsFiles, 'existsSync'> },
): void {
  const there = (cwd: string) => host.projectFolders.has(cwd) && os.files.existsSync(cwd)
  for (const t of e.terminals) {
    if (!there(t.cwd)) {
      host.log(`[agent-host] a terminal an update ended is not reopened: its folder is no project's or is gone (${t.cwd})`)
      continue
    }
    try {
      host.terminals.create(t.cwd, t.cols, t.rows)
    } catch (err) {
      host.log(`[agent-host] a terminal an update ended could not be reopened: ${errorMessage(err)}`)
    }
  }
  for (const r of e.runs) {
    if (!there(r.cwd)) {
      host.log(`[agent-host] a command an update ended is not started again: its folder is no project's or is gone (${r.cwd})`)
      continue
    }
    try {
      host.runs.run(r.cwd, r.command, 100, 30, `${RUN_RESTARTED_LINE}\r\n`)
    } catch (err) {
      host.log(`[agent-host] a command an update ended could not be started again: ${errorMessage(err)}`)
    }
  }
}
