import { getHeapSnapshot, getHeapSpaceStatistics } from 'node:v8'
import { RollingFile } from './log-file.js'
import { errnoCode } from './os/errors.js'
import type { Os } from './os/port.js'
import { realOs } from './os/real.js'

/**
 * The memory probe (#2792, docs/agent-host/host-process.md "Memory probe"): what the host and its windows hold, a line a
 * minute, for lining up with the OS's per-process samples over hours of ordinary use. Off unless a file named `on` is in
 * its folder, which is in the OS's temporary folder and never in the data folder: whoever reads the lines needs no access
 * to the person's store. Lines hold named numbers only, never text, an id or a path.
 */

/** The probe's folder in the OS's temporary folder */
export const PROBE_FOLDER = 'centralu-memory'
/** How often the switch is read and, while on, the host sampled; the window reports on the same beat */
export const PROBE_TICK_MS = 60_000
/** One file per host start, rolled once past this: about 60 hours of lines */
export const PROBE_LOG_BYTES = 2 * 1024 * 1024

const MB = 1024 * 1024
const tenthsOfMb = (bytes: number) => Math.round((bytes / MB) * 10) / 10

/** The host's own memory, in MB to a tenth: the process's totals, V8's heap by space, and the live handles by kind */
export function hostMemorySample(): Record<string, number> {
  const m = process.memoryUsage()
  const out: Record<string, number> = {
    rss: tenthsOfMb(m.rss),
    heapTotal: tenthsOfMb(m.heapTotal),
    heapUsed: tenthsOfMb(m.heapUsed),
    external: tenthsOfMb(m.external),
    arrayBuffers: tenthsOfMb(m.arrayBuffers),
  }
  for (const s of getHeapSpaceStatistics()) out[`space.${s.space_name}`] = tenthsOfMb(s.space_used_size)
  for (const kind of process.getActiveResourcesInfo()) out[`handles.${kind}`] = (out[`handles.${kind}`] ?? 0) + 1
  out.uptimeS = Math.round(process.uptime())
  return out
}

/** V8's heap snapshot streamed into a file only its owner may read; `wx`: one that is there already is never written over */
async function writeHeapSnapshot(os: Os, path: string): Promise<number> {
  const file = await os.files.promises.open(path, 'wx', 0o600)
  let bytes = 0
  try {
    for await (const chunk of getHeapSnapshot()) {
      const data: unknown = chunk
      if (!(data instanceof Uint8Array)) continue
      bytes += data.byteLength
      await file.write(data)
    }
  } catch (e) {
    // A part of a snapshot is of no use to anyone, and holds the person's text all the same
    await file.close().catch(() => {})
    await os.files.promises.unlink(path).catch(() => {})
    throw e
  }
  await file.close()
  return bytes
}

export type MemoryProbeOptions = {
  os?: Os
  /** The probe's folder; the OS's temporary folder's `centralu-memory` unless a test names its own */
  dir?: string
  pid?: number
  now?: () => number
  sample?: () => Record<string, number>
  snapshot?: (path: string) => Promise<number>
}

export type MemoryProbe = ReturnType<typeof createMemoryProbe>

/**
 * The switch is read on each tick: `on` there opens this host's file and writes its sample, gone closes the file. While on,
 * a file named `snapshot` asks for one heap snapshot; it is removed before the snapshot is taken, so a snapshot is never taken
 * twice for one ask, nor at all when the ask cannot be removed. A snapshot holds whatever the host holds, the person's
 * text among it, so it is written only when asked for and only its owner may read it.
 */
export function createMemoryProbe(opts: MemoryProbeOptions = {}) {
  const os = opts.os ?? realOs()
  const join = (...parts: string[]) => os.paths.path.join(...parts)
  const dir = opts.dir ?? join(os.env.temp, PROBE_FOLDER)
  const pid = opts.pid ?? process.pid
  const now = opts.now ?? Date.now
  const sample = opts.sample ?? hostMemorySample
  const snapshot = opts.snapshot ?? ((path: string) => writeHeapSnapshot(os, path))
  let file: RollingFile | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let ticking = false

  const line = (o: Record<string, unknown>) => file?.write(`${JSON.stringify({ at: new Date(now()).toISOString(), ...o })}\n`)

  const switchedOn = () => {
    try {
      return os.files.existsSync(join(dir, 'on'))
    } catch {
      return false
    }
  }

  /**
   * Linux's temporary folder is every account's: a folder another account made, or a link, could switch the probe on,
   * ask for snapshots, or have the lines appended where it chose. Only this account's own folder, not a link, is used,
   * and it is narrowed to its owner. macOS and Windows give each account a temporary folder of its own
   */
  function folderIsOurs(): boolean {
    if (!os.traits.modesGuardFiles) return true
    try {
      const st = os.files.lstatSync(dir)
      const uid = process.getuid?.()
      if (!st.isDirectory() || (uid !== undefined && st.uid !== uid)) return false
      if ((st.mode & 0o077) !== 0) os.files.chmodSync(dir, 0o700)
      return true
    } catch {
      return false
    }
  }

  function open(): void {
    if (file) return
    const f = new RollingFile(join(dir, `${pid}.jsonl`), PROBE_LOG_BYTES)
    file = f.isOpen ? f : null
  }

  function close(): void {
    file?.close()
    file = null
  }

  async function takeSnapshot(): Promise<void> {
    const ask = join(dir, 'snapshot')
    if (!os.files.existsSync(ask)) return
    try {
      os.files.unlinkSync(ask)
    } catch {
      return
    }
    const started = now()
    try {
      const bytes = await snapshot(join(dir, `${pid}-${started}.heapsnapshot`))
      line({ snapshot: { ms: now() - started, mb: tenthsOfMb(bytes) } })
    } catch (e) {
      // The code only: an error's message names the path, and with it the person's account name
      line({ snapshot: { failed: errnoCode(e) ?? 'unknown' } })
    }
  }

  async function tick(): Promise<void> {
    // A snapshot of a large heap takes seconds; the next tick waits for it rather than starting a second
    if (ticking) return
    ticking = true
    try {
      if (switchedOn() && folderIsOurs()) {
        open()
        line({ host: sample() })
        await takeSnapshot()
      } else close()
    } finally {
      ticking = false
    }
  }

  return {
    tick,
    /** A window's report: written while the probe is on; the answer tells the window whether to go on counting */
    report(p: { counts?: Record<string, number> }): { on: boolean } {
      const on = file !== null
      if (on && p.counts) line({ window: p.counts })
      return { on }
    },
    /** Reads the switch now and every tick after; the timer never keeps the host running */
    start(): void {
      if (timer) return
      // A probe that fails is no reason to trouble the host it watches
      const run = () => void tick().catch(() => {})
      run()
      timer = setInterval(run, PROBE_TICK_MS)
      timer.unref()
    },
    stop(): void {
      if (timer) clearInterval(timer)
      timer = null
      close()
    },
  }
}
