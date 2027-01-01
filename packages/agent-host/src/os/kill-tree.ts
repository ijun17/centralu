import { execFile, execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { powershell, systemTool, traitsFor } from '../os.js'
import { errnoCode } from './errors.js'
import { execFailure } from '../dev-services/exec-error.js'
import { POWERSHELL_ARGS, READ_ONCE, tableReader, type TableReader } from './process-table.js'
import { descendants } from '../dev-services/proc-table.js'
import { STOP_LIST_MS, STOP_READS_MS, TASKKILL_LIST_MS, TASKKILL_MS } from './stop-bounds.js'

export const KILL_GRACE_MS = 3000

export type KillablePty = {
  pid?: number
  kill(signal?: string): void
}

export type ProcRow = { pid: number; ppid: number; pgid: number }

function numberRows(out: string): [number, number, number][] {
  return out.split(/\r?\n/).flatMap((line): [number, number, number][] => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line)
    return m ? [[Number(m[1]), Number(m[2]), Number(m[3])]] : []
  })
}

export const parsePs = (out: string): ProcRow[] => numberRows(out).map(([pid, ppid, pgid]) => ({ pid, ppid, pgid }))

function groupsOf(pids: Iterable<number>, pgidOf: ReadonlyMap<number, number>, self: number): number[] {
  const selfPgid = pgidOf.get(self)
  const groups: number[] = []
  for (const pid of pids) {
    const g = pgidOf.get(pid)
    if (g === undefined || g <= 1) continue
    if (g === selfPgid) continue
    if (!groups.includes(g)) groups.push(g)
  }
  return groups
}

export function killTargets(rows: ProcRow[], root: number, self: number): number[] {
  const pgidOf = new Map<number, number>()
  for (const r of rows) pgidOf.set(r.pid, r.pgid)

  if (rows.length > 0 && !pgidOf.has(root)) return []
  if (rows.length === 0) pgidOf.set(root, root)

  return groupsOf(descendants(rows, [root]), pgidOf, self)
}

export function survivorTargets(rows: ProcRow[], first: readonly ProcRow[], self: number): number[] {
  const pgidOf = new Map<number, number>()
  for (const r of rows) pgidOf.set(r.pid, r.pgid)
  const survivors = first.filter((f) => pgidOf.get(f.pid) === f.pgid).map((f) => f.pid)
  return groupsOf(descendants(rows, survivors), pgidOf, self)
}

export function ownGroupPids(rows: readonly ProcRow[], from: readonly number[], self: number): number[] {
  const pgidOf = new Map<number, number>()
  for (const r of rows) pgidOf.set(r.pid, r.pgid)
  const own = pgidOf.get(self)
  if (own === undefined || own <= 1) return []
  return [...descendants(rows, from)].filter((pid) => pid !== self && pgidOf.get(pid) === own)
}

const PS_ARGS = ['-A', '-o', 'pid=,ppid=,pgid='] as const

function fireGroups(groups: readonly number[], signal: 'SIGTERM' | 'SIGKILL'): boolean {
  let hit = false
  for (const g of groups) {
    try {
      process.kill(-g, signal)
      hit = true
    } catch {}
  }
  return hit
}

function firePids(pids: readonly number[], signal: 'SIGTERM' | 'SIGKILL'): boolean {
  let hit = false
  for (const pid of pids) {
    try {
      process.kill(pid, signal)
      hit = true
    } catch {}
  }
  return hit
}

function snapshot(): ProcRow[] {
  try {
    return parsePs(execFileSync('ps', PS_ARGS, { encoding: 'utf8', timeout: 2000, windowsHide: true }))
  } catch {
    return []
  }
}

export type KillOs = LeftoverOs & { platform: NodeJS.Platform }

export function hasProcessGroups(platform: NodeJS.Platform = process.platform): boolean {
  return traitsFor(platform).hasProcessGroups
}

async function shootWindows(stops: readonly { handle: KillablePty; pid: number }[], os: KillOs): Promise<void> {
  const roots = stops.map(({ handle, pid }) => {
    const endRoot = async () => {
      try {
        await os.taskkill(pid, true)
      } catch {
        closeHandle(handle)
      }
    }
    return { pid, endRoot }
  })
  await stopTreesWindows(roots, os)
}

const stopping = new Map<Promise<void>, readonly { pid: number }[]>()

const queued = new Map<KillOs, { handle: KillablePty; pid: number }[]>()

function enqueue(handle: KillablePty, pid: number, os: KillOs): void {
  const batch = queued.get(os)
  if (batch) return void (batch.some((b) => b.pid === pid) || batch.push({ handle, pid }))
  const started = [{ handle, pid }]
  queued.set(os, started)
  const stop = new Promise<void>((resolve) => setImmediate(resolve)).then(() => {
    queued.delete(os)
    return shootWindows(started, os)
  })
  stopping.set(stop, started)
  const done = () => void stopping.delete(stop)
  stop.then(done, done)
}

export async function stopsSettled(boundMs: number): Promise<void> {
  if (stopping.size === 0) return
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      const pids = [...stopping.values()].flat().map((s) => s.pid).join(', ')
      console.error(`[agent-host] stopping process ${pids} and what it started had not ended after ${boundMs} ms; the host leaves without it`)
      resolve()
    }, boundMs)
  })
  try {
    await Promise.race([Promise.allSettled(stopping.keys()).then(() => undefined), late])
  } finally {
    clearTimeout(timer)
  }
}

function closeHandle(handle: KillablePty): void {
  try {
    handle.kill()
  } catch {}
}

function shoot(handle: KillablePty, signal: 'SIGTERM' | 'SIGKILL', os: KillOs = REAL_OS): ProcRow[] {
  const pid = handle.pid
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    try {
      if (os.platform === 'win32') handle.kill()
      else handle.kill(signal)
    } catch {}
    return []
  }
  if (os.platform === 'win32') {
    enqueue(handle, pid, os)
    return []
  }

  const rows = snapshot()
  const groupsHit = fireGroups(killTargets(rows, pid, process.pid), signal)
  const pidsHit = firePids(ownGroupPids(rows, [pid], process.pid), signal)
  if (!groupsHit && !pidsHit) {
    try {
      handle.kill(signal)
    } catch {}
  }
  if (!rows.some((r) => r.pid === pid)) return []
  const tree = descendants(rows, [pid])
  return rows.filter((r) => tree.has(r.pid))
}

export type NotedGroups = ReadonlyMap<number, { left: boolean; heldOnly?: boolean }>

export function notedGroups(rows: readonly ProcRow[], root: number, known: NotedGroups, self: number, heldOnly = false): NotedGroups {
  const rootRuns = rows.some((r) => r.pid === root)
  if (rows.length === 0 || (heldOnly && !rootRuns)) return known
  const live = new Set(rows.map((r) => r.pgid))
  const held = (g: number) => rows.some((r) => r.pid === g && rows.some((p) => p.pid === r.ppid && p.pgid === root))
  const kept: Map<number, { left: boolean; heldOnly?: boolean }> = new Map(heldOnly ? [] : [...known.keys()].filter((g) => live.has(g)).map((g) => [g, { left: true }]))
  if (rootRuns) for (const g of killTargets([...rows], root, self)) if (g !== root && (!heldOnly || held(g))) kept.set(g, { left: false, ...(heldOnly && { heldOnly }) })
  return kept
}

export function groupsChanged(known: NotedGroups): boolean {
  return [...known].some(([g, { left }]) => !answersSignalZero(-g) || (!left && !answersSignalZero(g)))
}

export async function noteGroups(root: number, known: NotedGroups, platform: NodeJS.Platform = process.platform, heldOnly = false): Promise<NotedGroups> {
  if (platform === 'win32') return new Map()
  let rows: ProcRow[] = []
  try {
    rows = parsePs((await runFile('ps', PS_ARGS, { encoding: 'utf8', timeout: 2000, windowsHide: true })).stdout)
  } catch {}
  return notedGroups(rows, root, known, process.pid, heldOnly)
}

export function killTree(handle: KillablePty, signal: 'SIGTERM' | 'SIGKILL', os: KillOs = REAL_OS): void {
  shoot(handle, signal, os)
}

export function stopTree(handle: KillablePty, graceMs: number, alive: () => boolean, os: KillOs = REAL_OS): void {
  const first = shoot(handle, 'SIGTERM', os)
  if (os.platform === 'win32') return
  const t = setTimeout(() => finish(handle, first, alive()), graceMs)
  t.unref?.()
}

export function stopGroup(pgid: number, graceMs: number): void {
  if (process.platform === 'win32' || !Number.isInteger(pgid) || pgid <= 1) return
  const rows = snapshot()
  const members = rows.filter((r) => r.pgid === pgid)
  if (rows.length > 0 && members.length === 0) return
  if (members.some((r) => r.pid === process.pid)) return
  try {
    process.kill(-pgid, 'SIGTERM')
  } catch {
    return
  }
  const t = setTimeout(() => {
    const now = snapshot()
    const targets = now.length > 0 ? survivorTargets(now, members, process.pid) : [pgid]
    fireGroups(targets, 'SIGKILL')
  }, graceMs)
  t.unref?.()
}

export type WinProcRow = { pid: number; ppid: number; created: number }

export const parseWinProcs = (out: string): WinProcRow[] => numberRows(out).map(([pid, ppid, created]) => ({ pid, ppid, created }))

export type EndedRoot = { pid: number; spawnedAt: number; exitedAt: number }

export const CLOCK_TICK_MS = 15.625

export function orphansOf(rows: readonly WinProcRow[], root: EndedRoot): WinProcRow[] {
  const found: WinProcRow[] = []
  const queue: WinProcRow[] = rows.filter((r) => r.ppid === root.pid && r.pid !== root.pid && r.created >= root.spawnedAt && r.created <= root.exitedAt + CLOCK_TICK_MS)
  const seen = new Set<number>([root.pid])
  for (let r = queue.shift(); r !== undefined; r = queue.shift()) {
    if (seen.has(r.pid)) continue
    seen.add(r.pid)
    found.push(r)
    for (const kid of rows) if (kid.ppid === r.pid && kid.created >= r.created && !seen.has(kid.pid)) queue.push(kid)
  }
  return found
}

export type LeftoverOs = {
  listProcesses: (timeoutMs?: number) => Promise<WinProcRow[]>
  taskkill: (pid: number, alone?: boolean, created?: number, readUntil?: number) => void | Promise<void>
  endParentsFirst?: (root: number) => Promise<boolean>
}

type StopRoot = { pid: number; spawnedAt?: number; startedHidden?: boolean }

export function taskkillTree(listed: string, root: number): number[] {
  const rows = listed.split(/\r?\n/).flatMap((line) => {
    const [pid, ppid] = (line.match(/\d+/g) ?? []).slice(-2).map(Number)
    return pid === undefined || ppid === undefined ? [] : [{ pid, ppid }]
  })
  return rows.at(-1)?.pid === root ? [...descendants(rows, [root])] : []
}

const REREAD_PAUSE_MS = 200

const runFile = promisify(execFile)
export const leftoverOs = (run: typeof runFile, table: () => TableReader | undefined = () => undefined, alive: (pid: number) => boolean = pidAlive, end = firePids): LeftoverOs => {
  const listProcesses = async (timeoutMs = 60_000): Promise<WinProcRow[]> => {
    const warm = table()
    if (warm) {
      try {
        return parseWinProcs(await warm.read(timeoutMs))
      } catch (e) {
        if (timedOut(e)) throw e
      }
    }
    const { stdout } = await run(powershell(), [...POWERSHELL_ARGS, READ_ONCE], { timeout: timeoutMs, windowsHide: true })
    return parseWinProcs(stdout)
  }
  const stillListed = async (pid: number, created: number, until: number): Promise<boolean> => {
    let read = listProcesses(until - Date.now() > TASKKILL_MS ? STOP_LIST_MS : TASKKILL_MS)
    for (let pause = REREAD_PAUSE_MS; ; pause *= 2) {
      try {
        return (await read).some((r) => r.pid === pid && r.created === created)
      } catch (e) {
        if (!alive(pid)) return false
        if (Date.now() + pause >= until) throw e
      }
      await new Promise((resolve) => setTimeout(resolve, pause))
      const left = Math.max(1, until - Date.now())
      read = within(listProcesses(left), left)
    }
  }
  return {
    listProcesses,
    endParentsFirst: async (root) => {
      const { stdout, stderr = '' } = await run(systemTool(['taskkill.exe']), ['/PID', String(root), '/T'], { timeout: TASKKILL_LIST_MS, windowsHide: true }).catch(execFailure)
      const [listed, ...below] = stdout ? [] : taskkillTree(stderr, root)
      if (listed === undefined) return false
      const rootEnded = end([listed], 'SIGKILL')
      end(below, 'SIGKILL')
      return rootEnded || !alive(root)
    },
    taskkill: async (pid, alone = false, created, readUntil = 0) => {
      if (!alive(pid)) throw gone(pid)
      if (created !== undefined && !(await stillListed(pid, created, readUntil))) throw gone(pid)
      try {
        await run(systemTool(['taskkill.exe']), ['/PID', String(pid), ...(alone ? [] : ['/T']), '/F'], { timeout: TASKKILL_MS, windowsHide: true })
      } catch (e) {
        if (!alive(pid)) throw gone(pid)
        throw e
      }
    },
  }
}

export function pidAlive(pid: number): boolean {
  if (!answersSignalZero(pid)) return false
  return process.platform !== 'linux' || !endedPerProcStat(() => readFileSync(`/proc/${pid}/stat`, 'utf8'), () => answersSignalZero(pid))
}

function answersSignalZero(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return errnoCode(e) === 'EPERM'
  }
}

function endedPerProcStat(stat: () => string, stillThere: () => boolean): boolean {
  try {
    const state = stat().split(') ').at(-1)?.[0]
    return state === 'Z' || state === 'X'
  } catch {
    return !stillThere()
  }
}

class ProcessGone extends Error {
  constructor(pid: number) {
    super(`process ${pid} is already gone`)
  }
}
const gone = (pid: number) => new ProcessGone(pid)
let warmTable: TableReader | undefined
const REAL_LEFTOVER_OS = leftoverOs(runFile, () => warmTable)

export function warmProcessTable(platform: NodeJS.Platform = process.platform): void {
  if (platform !== 'win32') return
  warmTable ??= tableReader()
  warmTable.warm()
}

export function stopProcessTable(): void {
  warmTable?.stop()
  warmTable = undefined
}
const REAL_OS: KillOs = { platform: process.platform, ...REAL_LEFTOVER_OS }

export async function collectOrphansWindows(root: EndedRoot, os: LeftoverOs = REAL_LEFTOVER_OS): Promise<number[]> {
  return collectAllOrphansWindows([root], os)
}

export async function collectAllOrphansWindows(roots: readonly EndedRoot[], os: LeftoverOs = REAL_LEFTOVER_OS): Promise<number[]> {
  if (roots.length === 0) return []
  let rows: WinProcRow[]
  try {
    rows = await os.listProcesses()
  } catch (e) {
    const pids = roots.map((r) => r.pid).join(', ')
    console.error(`[agent-host] the process table could not be read (${unread(e)}); what process ${pids} left running may still run`)
    return []
  }
  const readUntil = Date.now() + STOP_READS_MS
  const ended: number[] = []
  for (const root of roots) {
    const found = orphansOf(rows, root)
    const turnedAway = rows.filter((r) => r.ppid === root.pid && r.pid !== root.pid && !found.includes(r))
    if (turnedAway.length > 0) {
      const list = turnedAway.map((r) => `${r.pid} (created ${r.created})`).join(', ')
      console.error(`[agent-host] process ${root.pid} ran from ${root.spawnedAt} to ${root.exitedAt}; its children created outside that were left alone: ${list}`)
    }
    ended.push(...(await endInOrder(found, root.pid, os, readUntil)))
  }
  return ended
}

export async function stopTreeWindows(root: StopRoot, endRoot: () => void | Promise<void>, os: LeftoverOs = REAL_LEFTOVER_OS): Promise<number[]> {
  return stopTreesWindows([{ ...root, endRoot }], os)
}

export async function stopTreesWindows(roots: readonly (StopRoot & { endRoot: () => void | Promise<void> })[], os: LeftoverOs = REAL_LEFTOVER_OS): Promise<number[]> {
  if (roots.length === 0) return []
  const readUntil = Date.now() + STOP_READS_MS
  let rows: WinProcRow[]
  try {
    rows = await within(os.listProcesses(STOP_LIST_MS), STOP_LIST_MS)
  } catch (e) {
    const pids = roots.map((r) => r.pid).join(', ')
    console.error(`[agent-host] the process table could not be read (${unread(e)}); process ${pids} and what it started are ended as taskkill /T finds them`)
    await Promise.all(
      roots.map(async (root) => {
        try {
          if (root.startedHidden && (await os.endParentsFirst?.(root.pid))) return
          await os.taskkill(root.pid)
        } catch {
          await root.endRoot()
        }
      }),
    )
    return []
  }
  const now = Date.now()
  const trees = roots.map((root) => {
    const spawnedAt = root.spawnedAt ?? rows.find((r) => r.pid === root.pid)?.created
    return { root, tree: spawnedAt === undefined ? [] : orphansOf(rows, { pid: root.pid, spawnedAt, exitedAt: now }) }
  })
  await Promise.all(trees.map(async ({ root }) => root.endRoot()))
  return (await Promise.all(trees.map(({ root, tree }) => endInOrder(tree, root.pid, os, readUntil)))).flat()
}

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('timed out'), { killed: true })), ms)
    p.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e: unknown) => (clearTimeout(timer), reject(e instanceof Error ? e : new Error(String(e)))),
    )
  })
}

const timedOut = (e: unknown): boolean => typeof e === 'object' && e !== null && 'killed' in e && e.killed === true

function unread(e: unknown): string {
  return timedOut(e) ? 'timed out' : e instanceof Error ? e.message : 'unknown error'
}

async function endInOrder(found: readonly WinProcRow[], by: number, os: LeftoverOs, readUntil: number): Promise<number[]> {
  const ended: number[] = []
  const parents = new Set(found.map((r) => r.ppid))
  for (const r of found) {
    if (r.pid === process.pid) continue
    try {
      await os.taskkill(r.pid, parents.has(r.pid), r.created, readUntil)
      ended.push(r.pid)
    } catch (e) {
      if (e instanceof ProcessGone) continue
      const status = typeof e === 'object' && e !== null ? ('status' in e ? e.status : 'code' in e ? e.code : undefined) : undefined
      if (status !== 128) console.error(`[agent-host] process ${r.pid}, left running by ${by}, could not be ended (status ${String(status)}: ${e instanceof Error ? e.message.replace(/\s+/g, ' ').trim() : 'unknown error'})`)
    }
  }
  return ended
}

function finish(handle: KillablePty, first: ProcRow[], rootOurs: boolean): void {
  const rows = first.length > 0 ? snapshot() : []
  if (rows.length === 0) {
    if (rootOurs) killTree(handle, 'SIGKILL')
    return
  }

  const known = rootOurs ? first : first.filter((r) => r.pid !== handle.pid)
  const stillThere = known.filter((f) => rows.some((r) => r.pid === f.pid && r.pgid === f.pgid)).map((f) => f.pid)
  const groupsHit = fireGroups(survivorTargets(rows, known, process.pid), 'SIGKILL')
  const hit = firePids(ownGroupPids(rows, stillThere, process.pid), 'SIGKILL') || groupsHit
  if (hit || !rootOurs || !rows.some((r) => r.pid === handle.pid)) return
  try {
    handle.kill('SIGKILL')
  } catch {}
}
