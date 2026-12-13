import { execFile, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { constants } from 'node:os'
import { posix, win32, dirname, basename, join } from 'node:path'

export type Started = number | string
export type Proc = { pid: number; started: Started | null }
export type Holder = Proc & { at: number; command: string; cwd: string; child?: Proc }

export type Probe = {
  alive: (pid: number) => boolean
  startOf: (pid: number) => Started | null
}

const LOCK_NAME = 'centralu-e2e-lock.json'

export const lockFile = (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string => {
  if (env.E2E_LOCK_FILE) return env.E2E_LOCK_FILE
  return platform === 'win32' ? win32.join(env.ProgramData || 'C:\\ProgramData', LOCK_NAME) : posix.join('/tmp', LOCK_NAME)
}

const code = (err: unknown): string | undefined => (typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : undefined)

export const signalExit = (signal: string | null): number => 128 + (Object.entries(constants.signals).find(([name]) => name === signal)?.[1] ?? 1)

export const passesSignalOn = (platform: NodeJS.Platform = process.platform): boolean => platform !== 'win32'

export const withoutSeparator = (args: string[]): string[] => {
  const at = args.indexOf('--')
  return at < 0 ? args : args.filter((_, i) => i !== at)
}

export function startTimeCommand(pid: number, platform: NodeJS.Platform = process.platform): { file: string; args: string[] } {
  if (platform === 'win32') {
    return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', `([DateTimeOffset](Get-Process -Id ${pid} -ErrorAction Stop).StartTime).ToUnixTimeMilliseconds()`] }
  }
  return { file: 'ps', args: ['-o', 'lstart=', '-p', String(pid)] }
}

export type Run = (file: string, args: string[], env: Record<string, string>) => string | null
export type RunAsync = (file: string, args: string[], env: Record<string, string>) => Promise<string | null>
export type ReadText = (path: string) => string | null

export const PS_ENV = { LC_ALL: 'C', TZ: 'UTC0' }

const run: Run = (file, args, env) => {
  try {
    const out = execFileSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ...env } })
    return out.trim() || null
  } catch {
    return null
  }
}

const runAsync: RunAsync = (file, args, env) =>
  new Promise((resolve) => {
    try {
      execFile(file, args, { encoding: 'utf8', windowsHide: true, timeout: 30_000, env: { ...process.env, ...env } }, (err, stdout) => resolve(err ? null : stdout.trim() || null))
    } catch {
      resolve(null)
    }
  })

const readText: ReadText = (path) => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function parseLstart(text: string): number | null {
  const m = /^[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(text.trim())
  const month = m ? MONTHS.indexOf(m[1] ?? '') : -1
  if (!m || month < 0) return null
  return Date.UTC(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]))
}

export function procStamp(pid: number, read: ReadText = readText): string | null {
  const stat = read(`/proc/${pid}/stat`)
  const boot = read('/proc/sys/kernel/random/boot_id')?.trim()
  if (stat === null || !boot) return null
  const rest = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/)
  const ticks = rest[19]
  return ticks !== undefined && /^\d+$/.test(ticks) ? `${boot}:${ticks}` : null
}

const parseStart = (out: string | null, platform: NodeJS.Platform): number | null => {
  if (out === null) return null
  if (platform === 'win32') {
    const ms = Number(out)
    return Number.isFinite(ms) && ms > 0 ? ms : null
  }
  return parseLstart(out)
}

export function processStartTime(pid: number, ask: Run = run, platform: NodeJS.Platform = process.platform, read: ReadText = readText): Started | null {
  if (platform === 'linux') {
    const stamp = procStamp(pid, read)
    if (stamp !== null) return stamp
  }
  const { file, args } = startTimeCommand(pid, platform)
  return parseStart(ask(file, args, platform === 'win32' ? {} : PS_ENV), platform)
}

export async function processStartTimeAsync(pid: number, ask: RunAsync = runAsync, platform: NodeJS.Platform = process.platform, read: ReadText = readText): Promise<Started | null> {
  if (platform === 'linux') {
    const stamp = procStamp(pid, read)
    if (stamp !== null) return stamp
  }
  const { file, args } = startTimeCommand(pid, platform)
  return parseStart(await ask(file, args, platform === 'win32' ? {} : PS_ENV), platform)
}

export function ownStart(platform: NodeJS.Platform = process.platform, uptime: number = process.uptime(), now: number = Date.now()): Started | null {
  return platform === 'win32' ? Math.round(now - uptime * 1000) : processStartTime(process.pid, run, platform)
}

export const START_TOLERANCE_MS = 2000
const sameStart = (a: Started, b: Started): boolean => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= START_TOLERANCE_MS : typeof a !== typeof b || a === b)

export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return code(err) === 'EPERM'
  }
}

export const realProbe: Probe = { alive: isAlive, startOf: (pid) => (pid === process.pid ? ownStart() : processStartTime(pid)) }

export function procGone(p: Proc, probe: Probe): boolean {
  if (!probe.alive(p.pid)) return true
  if (p.started === null) return false
  const now = probe.startOf(p.pid)
  return now !== null && !sameStart(now, p.started)
}

export function cachedProbe(probe: Probe, now: () => number = Date.now, ttlMs = 60_000): Probe {
  const known = new Map<number, { at: number; value: Started | null }>()
  return {
    alive(pid) {
      const alive = probe.alive(pid)
      if (!alive) known.delete(pid)
      return alive
    },
    startOf(pid) {
      const seen = known.get(pid)
      if (seen && now() - seen.at < ttlMs) return seen.value
      const value = probe.startOf(pid)
      known.set(pid, { at: now(), value })
      return value
    },
  }
}

export function holderGone(h: Holder, probe: Probe): boolean {
  return procGone(h, probe) && (!h.child || procGone(h.child, probe))
}

const field = (v: unknown, name: string): unknown => {
  if (typeof v !== 'object' || v === null) return undefined
  const value: unknown = Reflect.get(v, name)
  return value
}

const asProc = (v: unknown): Proc | null => {
  if (typeof v !== 'object' || v === null) return null
  const pid = field(v, 'pid')
  const started = field(v, 'started')
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return null
  return { pid, started: (typeof started === 'number' && Number.isFinite(started)) || (typeof started === 'string' && started !== '' && started.length <= 200) ? started : null }
}

export function readHolder(path: string): Holder | null | 'unreadable' {
  let text = ''
  for (let attempt = 0; ; attempt++) {
    try {
      text = readFileSync(path, 'utf8')
      break
    } catch (err) {
      if (code(err) === 'ENOENT') return null
      if (attempt >= 10) return 'unreadable'
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
  try {
    const v: unknown = JSON.parse(text)
    const p = asProc(v)
    if (!p) return 'unreadable'
    const child = asProc(field(v, 'child'))
    const at = field(v, 'at')
    const command = field(v, 'command')
    const cwd = field(v, 'cwd')
    return { ...p, at: typeof at === 'number' ? at : 0, command: typeof command === 'string' ? command : '', cwd: typeof cwd === 'string' ? cwd : '', ...(child ? { child } : {}) }
  } catch {
    return 'unreadable'
  }
}

export type Generation = { gen: number; path: string }

export function generations(file: string): Generation[] {
  const folder = dirname(file)
  const prefix = `${basename(file)}.`
  let names: string[] = []
  try {
    names = readdirSync(folder)
  } catch (err) {
    if (code(err) !== 'ENOENT') throw err
    mkdirSync(folder, { recursive: true })
  }
  const found: Generation[] = []
  for (const name of names) {
    const rest = name.startsWith(prefix) ? name.slice(prefix.length) : ''
    if (/^\d{1,15}$/.test(rest)) found.push({ gen: Number(rest), path: join(folder, name) })
  }
  return found.sort((a, b) => a.gen - b.gen)
}

export type Held = {
  release: () => void
  setChild: (child: Proc) => void
  holder: Holder
  readonly released: boolean
}
export type Attempt = { ok: true; held: Held; tookOver: Holder[] } | { ok: false; holder: Holder | null | 'unreadable'; path: string; tookOver: Holder[] }

export function describeSelf(command: string, probe: Probe = realProbe, now: () => number = Date.now): Holder {
  const line = command.replace(/\s+/g, ' ').trim()
  return { pid: process.pid, started: probe.startOf(process.pid), at: now(), command: line.length > 160 ? `${line.slice(0, 157)}...` : line, cwd: process.cwd() }
}

function linkNew(path: string, holder: Holder, link: (existing: string, created: string) => void = linkSync): void {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  const data = JSON.stringify(holder)
  writeFileSync(tmp, data)
  try {
    try {
      link(tmp, path)
    } catch (err) {
      const c = code(err)
      if (c === 'EEXIST') throw err
      if (c !== 'EPERM' && c !== 'ENOTSUP' && c !== 'EXDEV' && c !== 'ENOSYS') {
        throw new Error(`cannot create the lock ${path} (${c ?? (err instanceof Error ? err.message : String(err))}): the folder must support hard links (FAT and exFAT volumes do not); point E2E_LOCK_FILE at a file on another volume`)
      }
      writeFileSync(path, data, { flag: 'wx' })
    }
  } finally {
    try {
      unlinkSync(tmp)
    } catch {}
  }
}

const remove = (path: string) => {
  try {
    unlinkSync(path)
  } catch {}
}

export type Hooks = { afterJudged?: (judged: Holder | null) => void; link?: (existing: string, created: string) => void }

export function tryAcquire(file: string, self: Holder, probe: Probe = realProbe, hooks: Hooks = {}): Attempt {
  for (let attempt = 0; attempt < 12; attempt++) {
    const all = generations(file)
    const top = all[all.length - 1]
    let judged: Holder | null = null
    if (top) {
      const holder = readHolder(top.path)
      if (holder === null) continue
      if (holder === 'unreadable' || !holderGone(holder, probe)) return { ok: false, holder, path: top.path, tookOver: [] }
      judged = holder
    }
    hooks.afterJudged?.(judged)
    const next = (top?.gen ?? 0) + 1
    const mine = `${file}.${next}`
    try {
      linkNew(mine, self, hooks.link)
    } catch (err) {
      if (code(err) !== 'EEXIST') throw err
      continue
    }
    const others = generations(file).filter((g) => g.gen !== next)
    let withdraw = false
    for (const g of others) {
      if (g.gen > next) {
        withdraw = true
        break
      }
      const h = readHolder(g.path)
      if (h === null || h === 'unreadable') continue
      if (!holderGone(h, probe)) withdraw = true
    }
    if (withdraw) {
      remove(mine)
      continue
    }
    for (const g of others) {
      const o = readHolder(g.path)
      if (o !== null && o !== 'unreadable' && holderGone(o, probe)) remove(g.path)
    }
    return { ok: true, held: held(mine, self), tookOver: judged === null ? [] : [judged] }
  }
  const all = generations(file)
  const top = all[all.length - 1]
  return { ok: false, holder: top ? readHolder(top.path) : null, path: top?.path ?? file, tookOver: [] }
}

function held(path: string, self: Holder): Held {
  let current = self
  let released = false
  const ours = () => {
    const r = readHolder(path)
    return r !== null && r !== 'unreadable' && r.pid === current.pid && r.started === current.started && r.at === current.at
  }
  const replace = (next: Holder): boolean => {
    if (released || !ours()) return false
    const data = JSON.stringify(next)
    for (let attempt = 0; attempt < 40; attempt++) {
      const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
      try {
        writeFileSync(tmp, data)
        renameSync(tmp, path)
        current = next
        return true
      } catch {
        remove(tmp)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
      }
    }
    return false
  }
  return {
    get holder() {
      return current
    },
    get released() {
      return released
    },
    setChild(child) {
      replace({ ...current, child })
    },
    release() {
      if (released) return
      released = true
      const own = ours()
      if (own) remove(path)
    },
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export type TrackOptions = {
  ask?: (pid: number) => Promise<Started | null>
  alive?: (pid: number) => boolean
  retryMs?: number
}

export async function trackChild(h: Held, pid: number, opts: TrackOptions = {}): Promise<void> {
  const ask = opts.ask ?? ((p: number) => processStartTimeAsync(p))
  const alive = opts.alive ?? isAlive
  h.setChild({ pid, started: null })
  let wait = opts.retryMs ?? 500
  while (!h.released) {
    const started = await ask(pid)
    if (started !== null) {
      h.setChild({ pid, started })
      return
    }
    if (!alive(pid)) return
    await sleep(wait)
    wait = Math.min(wait * 2, 10_000)
  }
}

export type StartedRun = { pid: number | undefined; done: Promise<number> }

export function runsInTurn(h: Held, track: (h: Held, pid: number) => Promise<void> = trackChild): (start: () => StartedRun) => Promise<number> {
  let tracking: Promise<void> = Promise.resolve()
  return async (start) => {
    await tracking
    const run = start()
    if (run.pid !== undefined) tracking = track(h, run.pid)
    return run.done
  }
}

const minutes = (ms: number) => (ms < 90_000 ? `${Math.max(0, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`)

export function waitingLine(holder: Holder | null | 'unreadable', path: string, now: number = Date.now()): string {
  if (holder === 'unreadable') return `waiting for the e2e lock: ${path} is not a lock this tool wrote (it names no holder); delete it if no run holds it`
  if (holder === null) return 'waiting for the e2e lock'
  const since = holder.at > 0 ? ` since ${new Date(holder.at).toTimeString().slice(0, 8)} (${minutes(now - holder.at)} ago)` : ''
  const child = holder.child ? `, running as pid ${holder.child.pid}` : ''
  return `waiting for the e2e lock: held by pid ${holder.pid}${child}${holder.command ? ` (${holder.command})` : ''}${holder.cwd ? ` in ${holder.cwd}` : ''}${since}`
}

export type AcquireOptions = {
  file?: string
  command: string
  probe?: Probe
  pollMs?: number
  say?: (line: string) => void
  now?: () => number
  signal?: AbortSignal
}

export async function acquireLock(opts: AcquireOptions): Promise<Held> {
  const file = opts.file ?? lockFile()
  const now = opts.now ?? Date.now
  const probe = cachedProbe(opts.probe ?? realProbe, now)
  const say = opts.say ?? ((line: string) => console.error(`e2e lock: ${line}`))
  const self = describeSelf(opts.command, probe, now)
  let shown = ''
  let shownAt = 0
  for (;;) {
    const r = tryAcquire(file, self, probe)
    for (const gone of r.tookOver) say(`the holder, pid ${gone.pid}${gone.command ? ` (${gone.command})` : ''}, is gone; taking the lock over`)
    if (r.ok) return r.held
    const line = waitingLine(r.holder, r.path, now())
    if (line.replace(/ \(\d+ (s|min) ago\)/, '') !== shown || now() - shownAt >= 60_000) {
      say(line)
      shown = line.replace(/ \(\d+ (s|min) ago\)/, '')
      shownAt = now()
    }
    await new Promise<void>((resolve, reject) => {
      if (opts.signal?.aborted) return reject(new Error('stopped while waiting for the e2e lock'))
      const timer = setTimeout(resolve, opts.pollMs ?? 1000)
      opts.signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer)
          reject(new Error('stopped while waiting for the e2e lock'))
        },
        { once: true },
      )
    })
  }
}
