import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryProbe, hostMemorySample, PROBE_TICK_MS } from './memory-probe.js'
import { createRpcHandler } from './rpc.js'
import { Store } from './dev-services/store.js'
import { testHost } from './test-host.js'
import { removeTree, tempRoot } from './temp-dir.test-helpers.js'
import { realOs } from './os/real.js'
import type { Os } from './os/port.js'
import type { AgentAdapter } from './adapters/contract.js'
import type { ToolName } from '@cc/protocol'
import { SLOW } from '../../../tooling/test-timing.js'

const { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } = realOs().files
const join = (...parts: string[]) => realOs().paths.path.join(...parts)

const roots: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const r of roots.splice(0)) await removeTree(r)
})

/** A probe over a folder of the test's own, with a fixed host sample and a snapshot that writes a small file */
function probe(o: { snapshot?: (path: string) => Promise<number>; os?: Os } = {}) {
  const root = tempRoot('cc-memory-probe-')
  roots.push(root)
  const dir = join(root, 'centralu-memory')
  const snapshots: string[] = []
  const p = createMemoryProbe({
    ...(o.os ? { os: o.os } : {}),
    dir,
    pid: 4242,
    now: () => Date.UTC(2026, 11, 13, 12, 0),
    sample: () => ({ rss: 120.5, heapUsed: 60.1 }),
    snapshot:
      o.snapshot ??
      (async (path) => {
        snapshots.push(path)
        writeFileSync(path, 'x'.repeat(2048), { mode: 0o600, flag: 'wx' })
        return 2048
      }),
  })
  const lines = () => (existsSync(join(dir, '4242.jsonl')) ? readFileSync(join(dir, '4242.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>) : [])
  const switchOn = () => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'on'), '')
  }
  return { p, dir, root, lines, switchOn, snapshots }
}

describe('the memory probe', () => {
  it('while off writes nothing, makes no folder, takes no snapshot, and answers a window off', async () => {
    const { p, root, dir, snapshots } = probe()
    await p.tick()
    expect(snapshots).toEqual([])
    expect(p.report({ counts: { domElements: 900 } })).toEqual({ on: false })
    expect(existsSync(dir)).toBe(false)
    expect(readdirSync(root)).toEqual([])
  })

  it('switched on writes the host line each tick and the window line on each report, and stops when the switch goes', async () => {
    const { p, dir, lines, switchOn } = probe()
    switchOn()
    await p.tick()
    expect(p.report({ counts: { domElements: 900, 'store.chatItems': 4000 } })).toEqual({ on: true })
    // A window that only asks writes nothing
    expect(p.report({})).toEqual({ on: true })
    await p.tick()
    expect(lines()).toEqual([
      { at: '2026-12-13T12:00:00.000Z', host: { rss: 120.5, heapUsed: 60.1 } },
      { at: '2026-12-13T12:00:00.000Z', window: { domElements: 900, 'store.chatItems': 4000 } },
      { at: '2026-12-13T12:00:00.000Z', host: { rss: 120.5, heapUsed: 60.1 } },
    ])
    unlinkSync(join(dir, 'on'))
    await p.tick()
    expect(p.report({ counts: { domElements: 1 } })).toEqual({ on: false })
    expect(lines()).toHaveLength(3)
  })

  it.skipIf(process.platform === 'win32')('makes its file readable by its owner only', async () => {
    const { p, dir, switchOn } = probe()
    switchOn()
    await p.tick()
    expect(statSync(join(dir, '4242.jsonl')).mode & 0o777).toBe(0o600)
  })

  it('takes no heap snapshot unless asked, one per ask, and removes the ask first', async () => {
    const { p, dir, lines, switchOn, snapshots } = probe()
    switchOn()
    await p.tick()
    await p.tick()
    expect(snapshots).toEqual([])
    writeFileSync(join(dir, 'snapshot'), '')
    await p.tick()
    await p.tick()
    expect(snapshots).toEqual([join(dir, `4242-${Date.UTC(2026, 11, 13, 12, 0)}.heapsnapshot`)])
    expect(existsSync(join(dir, 'snapshot'))).toBe(false)
    expect(lines().filter((l) => 'snapshot' in l)).toEqual([{ at: '2026-12-13T12:00:00.000Z', snapshot: { ms: 0, mb: 0 } }])
  })

  it('writes the real snapshot as V8 gives it, readable by its owner only, and never over a file already there', async () => {
    const root = tempRoot('cc-memory-probe-')
    roots.push(root)
    const dir = join(root, 'centralu-memory')
    mkdirSync(dir)
    writeFileSync(join(dir, 'on'), '')
    writeFileSync(join(dir, 'snapshot'), '')
    const p = createMemoryProbe({ dir, pid: 7, now: () => 1 })
    await p.tick()
    const path = join(dir, '7-1.heapsnapshot')
    expect(readFileSync(path, 'utf8').slice(0, 40)).toMatch(/^\{"snapshot":\{/)
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600)
    const written = readFileSync(join(dir, '7.jsonl'), 'utf8')
    expect(written).toMatch(/"snapshot":\{"ms":\d+,"mb":[\d.]+\}/)
    // A second ask in the same millisecond finds the file there and writes nothing over it
    writeFileSync(join(dir, 'snapshot'), '')
    await p.tick()
    expect(readFileSync(join(dir, '7.jsonl'), 'utf8')).toContain('"failed":"EEXIST"')
  }, 60_000 * SLOW)

  it('takes no snapshot while switched off, even when asked', async () => {
    const { p, dir, snapshots } = probe()
    mkdirSync(dir)
    writeFileSync(join(dir, 'snapshot'), '')
    await p.tick()
    expect(snapshots).toEqual([])
    expect(existsSync(join(dir, 'snapshot'))).toBe(true)
  })

  it('takes no snapshot when the ask cannot be removed: one ask is one snapshot at most', async () => {
    const real = realOs()
    const os: Os = { ...real, files: { ...real.files, unlinkSync: () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }) } } }
    const { p, dir, switchOn, snapshots } = probe({ os })
    switchOn()
    writeFileSync(join(dir, 'snapshot'), '')
    await p.tick()
    await p.tick()
    expect(snapshots).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('stays off in a folder that is a link, and narrows its own folder to its owner', async () => {
    const { p, root, dir, lines, switchOn } = probe()
    const elsewhere = join(root, 'elsewhere')
    mkdirSync(elsewhere)
    writeFileSync(join(elsewhere, 'on'), '')
    realOs().files.symlinkSync(elsewhere, dir, 'dir')
    await p.tick()
    expect(p.report({ counts: { domElements: 1 } })).toEqual({ on: false })
    expect(readdirSync(elsewhere)).toEqual(['on'])
    unlinkSync(dir)
    switchOn()
    realOs().files.chmodSync(dir, 0o755)
    await p.tick()
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(lines()).toHaveLength(1)
  })

  it.skipIf(process.platform === 'win32')("stays off in another account's folder", async () => {
    const real = realOs()
    const lstatSync = ((path: string) => Object.assign(Object.create(real.files.lstatSync(path)) as object, { uid: (process.getuid?.() ?? 0) + 1 })) as Os['files']['lstatSync']
    const { p, switchOn, lines } = probe({ os: { ...real, files: { ...real.files, lstatSync } } })
    switchOn()
    await p.tick()
    expect(p.report({ counts: { domElements: 1 } })).toEqual({ on: false })
    expect(lines()).toEqual([])
  })

  it('says only the code of a snapshot that failed, never its message, which names the path', async () => {
    const { p, dir, lines, switchOn } = probe({ snapshot: async (path) => Promise.reject(Object.assign(new Error(`EACCES: permission denied, open '${path}'`), { code: 'EACCES' })) })
    switchOn()
    writeFileSync(join(dir, 'snapshot'), '')
    await p.tick()
    expect(lines().at(-1)).toEqual({ at: '2026-12-13T12:00:00.000Z', snapshot: { failed: 'EACCES' } })
    expect(readFileSync(join(dir, '4242.jsonl'), 'utf8')).not.toContain(dir)
  })

  it('starts no second tick while a snapshot is still being written', async () => {
    let release!: () => void
    let taken = 0
    const { p, dir, switchOn, lines } = probe({
      snapshot: () => {
        taken++
        return new Promise<number>((r) => (release = () => r(1)))
      },
    })
    switchOn()
    writeFileSync(join(dir, 'snapshot'), '')
    const first = p.tick()
    await vi.waitFor(() => expect(taken).toBe(1))
    writeFileSync(join(dir, 'snapshot'), '')
    await p.tick()
    expect(taken).toBe(1)
    expect(lines().filter((l) => 'host' in l)).toHaveLength(1)
    release()
    await first
  })

  it('reads the switch on a timer that does not keep the process alive', async () => {
    const intervals = vi.spyOn(globalThis, 'setInterval')
    const { p: real } = probe()
    real.start()
    const made = intervals.mock.results[0]!.value as NodeJS.Timeout
    expect(made.hasRef()).toBe(false)
    real.stop()
    intervals.mockRestore()
    vi.useFakeTimers()
    const { p, lines, switchOn } = probe()
    switchOn()
    p.start()
    await vi.waitFor(() => expect(lines()).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(PROBE_TICK_MS)
    expect(lines()).toHaveLength(2)
    p.stop()
    await vi.advanceTimersByTimeAsync(PROBE_TICK_MS * 3)
    expect(lines()).toHaveLength(2)
  })

  it('samples the host in named numbers only', () => {
    const s = hostMemorySample()
    expect(s.rss).toBeGreaterThan(0)
    expect(s.heapUsed).toBeGreaterThan(0)
    expect(Object.keys(s).some((k) => k.startsWith('space.'))).toBe(true)
    for (const [k, v] of Object.entries(s)) {
      expect(k).toMatch(/^[a-zA-Z][a-zA-Z0-9._]*$/)
      expect(typeof v).toBe('number')
    }
  })

  describe('through the RPC door', () => {
    const rpcOf = (memoryProbe?: { report: (p: { counts?: Record<string, number> }) => { on: boolean } }) => {
      const adapters = new Map<ToolName, AgentAdapter>()
      return createRpcHandler(testHost(new Store(), adapters, () => {}), adapters, memoryProbe ? { memoryProbe } : {})
    }

    it('answers off on a host without the probe', async () => {
      expect(await rpcOf()('ui.reportMemory', { counts: { domElements: 3 } })).toEqual({ on: false })
    })

    it('hands the counts on, and refuses a count that is text, a fraction, or under a key that is not a name', async () => {
      const reports: unknown[] = []
      const rpc = rpcOf({ report: (p) => (reports.push(p), { on: true }) })
      expect(await rpc('ui.reportMemory', { counts: { domElements: 3, 'store.chatItems': 10 } })).toEqual({ on: true })
      expect(reports).toEqual([{ counts: { domElements: 3, 'store.chatItems': 10 } }])
      await expect(rpc('ui.reportMemory', { counts: { domElements: 'secret text' } })).rejects.toThrow()
      await expect(rpc('ui.reportMemory', { counts: { domElements: 1.5 } })).rejects.toThrow()
      await expect(rpc('ui.reportMemory', { counts: { '/Users/me/project': 1 } })).rejects.toThrow()
      expect(reports).toHaveLength(1)
    })
  })
})
