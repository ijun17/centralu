import { isObj } from '../kernel/json-value.js'
import { createHash, randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { userInfo } from 'node:os'
import { wireSegments } from '@cc/protocol'
import { hasPs } from '../os.js'
import { execText } from '../os/exec.js'
import { KILL_GRACE_MS } from '../os/kill-tree.js'
import { environmentValues } from '../os/process-env.js'
import { ancestors, descendants } from '../dev-services/proc-table.js'

export const OWNER_MARK = 'CENTRALU_OWNER'

export function ownerMarkFor(dbPath: string): string {
  return dbPath === ':memory:' ? randomBytes(8).toString('hex') : createHash('sha256').update(dbPath).digest('hex').slice(0, 16)
}

export function markOwnChildren(dbPath: string, env: Record<string, string | undefined> = process.env): void {
  env[OWNER_MARK] = ownerMarkFor(dbPath)
}
export type StrayProcess = {
  pid: number
  command: string
  cwd: string
}

export type PsRow = { pid: number; ppid: number; tty: string; command: string }

export function parsePsRows(out: string): PsRow[] {
  const rows: PsRow[] = []
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
    if (!m) continue
    const [, pid, ppid, tty = '', command = ''] = m
    rows.push({ pid: Number(pid), ppid: Number(ppid), tty, command: command.trim() })
  }
  return rows
}

export function parseLsofCwd(out: string): Map<number, string> {
  const cwds = new Map<number, string>()
  let pid: number | null = null
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1)) || null
    else if (line.startsWith('n') && pid !== null) {
      if (!cwds.has(pid)) cwds.set(pid, line.slice(1))
    }
  }
  return cwds
}

export function noTty(tty: string): boolean {
  return tty === '??' || tty === '?' || tty === '-'
}

export function insideAny(cwd: string, roots: readonly string[]): string | null {
  const parts = wireSegments(cwd)
  for (const root of roots) {
    const rp = wireSegments(root)
    if (rp.length === 0 || parts.length < rp.length) continue
    if (rp.every((seg, i) => parts[i] === seg)) return root
  }
  return null
}

function candidatesOf(rows: readonly PsRow[], cwdOf: ReadonlyMap<number, string>, roots: readonly string[], selfPid: number): Map<number, string> {
  const ours = descendants(rows, [selfPid])
  const launchers = ancestors(rows, [selfPid])
  const candidates = new Map<number, string>()
  for (const r of rows) {
    if (r.pid <= 1 || ours.has(r.pid) || launchers.has(r.pid)) continue
    if (!noTty(r.tty)) continue
    const cwd = cwdOf.get(r.pid)
    if (!cwd || !insideAny(cwd, roots)) continue
    candidates.set(r.pid, cwd)
  }
  return candidates
}

export function markAsked(rows: readonly PsRow[], cwdOf: ReadonlyMap<number, string>, roots: readonly string[], selfPid: number): number[] {
  const candidates = [...candidatesOf(rows, cwdOf, roots, selfPid).keys()]
  const listed = new Set(rows.map((r) => r.pid))
  return [...new Set([...candidates, ...ancestors(rows, candidates)])].filter((pid) => pid > 1 && listed.has(pid)).sort((a, b) => a - b)
}

export function pickStrays(
  rows: readonly PsRow[],
  cwdOf: ReadonlyMap<number, string>,
  roots: readonly string[],
  selfPid: number,
  marks: ReadonlyMap<number, string>,
  mark: string,
): StrayProcess[] {
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  const ourStart = (pid: number): boolean => {
    const seen = new Set<number>()
    for (let row = byPid.get(pid); row && row.pid > 1 && !seen.has(row.pid); row = byPid.get(row.ppid)) {
      const found = marks.get(row.pid)
      if (found !== undefined) return found === mark
      seen.add(row.pid)
    }
    return false
  }
  const out: StrayProcess[] = []
  for (const [pid, cwd] of candidatesOf(rows, cwdOf, roots, selfPid)) {
    const row = byPid.get(pid)
    if (row && ourStart(pid)) out.push({ pid, command: row.command, cwd })
  }
  return out.sort((a, b) => a.pid - b.pid)
}

const LIST_TIMEOUT_MS = 12_000

type Run = (file: string, args: string[], opts: { maxBuffer: number; timeoutMs: number }) => Promise<{ stdout: string }>

const exec: Run = (file, args, opts) => execText(file, args, opts)

function unread(what: string, e: unknown): void {
  console.error(`[strays] ${what} could not be read (${isObj(e) && typeof e.message === 'string' ? e.message.split('\n')[0] : String(e)}); leftovers may be missing from the list`)
}

async function psRows(run: Run): Promise<PsRow[]> {
  try {
    const { stdout } = await run('ps', ['-U', userInfo().username, '-o', 'pid=,ppid=,tty=,command='], { maxBuffer: 8 * 1024 * 1024, timeoutMs: LIST_TIMEOUT_MS })
    return parsePsRows(stdout)
  } catch (e) {
    unread('the process list', e)
    return []
  }
}

async function cwdsOf(run: Run, pids: readonly number[]): Promise<Map<number, string>> {
  if (pids.length === 0) return new Map()
  try {
    const { stdout } = await run('lsof', ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn'], { maxBuffer: 8 * 1024 * 1024, timeoutMs: LIST_TIMEOUT_MS })
    return parseLsofCwd(stdout)
  } catch (e) {
    const partial = isObj(e) && typeof e.stdout === 'string' ? e.stdout : undefined
    if (isObj(e) && (e.ended !== undefined || e.signal != null || typeof e.code === 'string')) unread('the working folders', e)
    return partial ? parseLsofCwd(partial) : new Map()
  }
}

export async function scanProcesses(run: Run = exec): Promise<{ rows: PsRow[]; cwdOf: Map<number, string> }> {
  const rows = await psRows(run)
  const cwdOf = await cwdsOf(run, rows.filter((r) => r.pid > 1 && noTty(r.tty)).map((r) => r.pid))
  return { rows, cwdOf }
}

async function ownerMarks(pids: readonly number[]): Promise<Map<number, string>> {
  try {
    return await environmentValues(OWNER_MARK, pids)
  } catch (e) {
    unread('the processes\' owner marks', e)
    return new Map()
  }
}

export async function findStrays(
  roots: readonly string[],
  selfPid = process.pid,
  mark: string | undefined = process.env[OWNER_MARK],
): Promise<StrayProcess[]> {
  if (!hasPs() || roots.length === 0 || !mark) return []
  const { rows, cwdOf } = await scanProcesses()
  const resolved = resolveRoots(roots)
  const marks = await ownerMarks(markAsked(rows, cwdOf, resolved, selfPid))
  return pickStrays(rows, cwdOf, resolved, selfPid, marks, mark)
}

function resolveRoots(roots: readonly string[]): string[] {
  const out = new Set<string>()
  for (const r of roots) {
    out.add(r)
    try {
      out.add(realpathSync(r))
    } catch {}
  }
  return [...out]
}

export type StrayStopDeps = {
  find: typeof findStrays
  kill: (pid: number, signal: NodeJS.Signals) => void
  graceMs: number
}

const REAL_STRAY_STOP: StrayStopDeps = { find: findStrays, kill: (pid, signal) => process.kill(pid, signal), graceMs: KILL_GRACE_MS }

export async function stopStrays(
  pids: readonly number[],
  roots: readonly string[],
  selfPid = process.pid,
  deps: StrayStopDeps = REAL_STRAY_STOP,
): Promise<{ stopped: number }> {
  const shoot = async (targets: readonly StrayProcess[], signal: NodeJS.Signals): Promise<StrayProcess[]> => {
    const live = new Map((await deps.find(roots, selfPid)).map((s) => [s.pid, s]))
    const hit: StrayProcess[] = []
    for (const target of targets) {
      const now = live.get(target.pid)
      if (!now || (target.command && now.command !== target.command)) continue
      try {
        deps.kill(target.pid, signal)
        hit.push(now)
      } catch {}
    }
    return hit
  }
  const termed = await shoot(
    pids.map((pid) => ({ pid, command: '', cwd: '' })),
    'SIGTERM',
  )
  if (termed.length > 0) {
    const t = setTimeout(() => void shoot(termed, 'SIGKILL').catch(() => {}), deps.graceMs)
    t.unref?.()
  }
  return { stopped: termed.length }
}
