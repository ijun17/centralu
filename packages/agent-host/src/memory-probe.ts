import { getHeapSnapshot, getHeapSpaceStatistics } from 'node:v8'
import { RollingFile } from './log-file.js'
import { errnoCode } from './os/errors.js'
import type { Os } from './os/port.js'
import { realOs } from './os/real.js'

export const PROBE_FOLDER = 'centralu-memory'
export const PROBE_TICK_MS = 60_000
export const PROBE_LOG_BYTES = 2 * 1024 * 1024

const MB = 1024 * 1024
const tenthsOfMb = (bytes: number) => Math.round((bytes / MB) * 10) / 10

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
    await file.close().catch(() => {})
    await os.files.promises.unlink(path).catch(() => {})
    throw e
  }
  await file.close()
  return bytes
}

export type MemoryProbeOptions = {
  os?: Os
  dir?: string
  pid?: number
  now?: () => number
  sample?: () => Record<string, number>
  snapshot?: (path: string) => Promise<number>
}

export type MemoryProbe = ReturnType<typeof createMemoryProbe>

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
      line({ snapshot: { failed: errnoCode(e) ?? 'unknown' } })
    }
  }

  async function tick(): Promise<void> {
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
    report(p: { counts?: Record<string, number> }): { on: boolean } {
      const on = file !== null
      if (on && p.counts) line({ window: p.counts })
      return { on }
    },
    start(): void {
      if (timer) return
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
