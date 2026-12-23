import { appKeyOf } from '@cc/protocol'
import { AppProcess, AppStartError, type SpawnSpec } from '../process/miniapp-process.js'
import { folderFingerprint } from '../found/fingerprint.js'
import type { AppEntry, AppTool, Blocker } from './miniapp-entry.js'
import type { NewError } from './errors.js'
import { toolNameError } from '../rules/manifest.js'
import type { AppRef } from '../rules/ref.js'
import type { RuntimeTiming } from './runtime-types.js'
import { AppUnavailableError } from '../rules/unavailable.js'
import { visibilityOf } from '../rules/visibility.js'
import { sleep } from '../../timing.js'

export type LifecycleHost = {
  readonly timing: RuntimeTiming
  disposed(): boolean
  appsChanged(): void
  recordError(e: AppEntry, b: NewError, proc?: AppProcess | null): void
  blocker(e: AppEntry): Blocker | null
  spawnSpec(e: AppEntry, pipeId: number): SpawnSpec
  snapshot(e: AppEntry, stamp: string): void
  find(ref: AppRef): AppEntry | undefined
  label(ref: AppRef): string
  busyRecorded(e: AppEntry, reason: string | null): void
}

export class AppLifecycle {
  constructor(private host: LifecycleHost) {}

  private viewHolds = new Map<string, number>()
  private pipeSeq = 0
  private spawned = new Set<AppProcess>()

  async use<T>(e: AppEntry, fn: (proc: AppProcess) => Promise<T>): Promise<T> {
    e.life.inflight += 1
    this.clearIdle(e)
    try {
      return await fn(await this.ensureRunning(e))
    } finally {
      e.life.inflight -= 1
      if (e.life.inflight === 0) for (const w of e.life.idleWaiters.splice(0)) w()
      this.armIdle(e)
    }
  }

  drain(e: AppEntry, ms: number): Promise<boolean> {
    if (e.life.inflight === 0) return Promise.resolve(true)
    return new Promise((resolve) => {
      const waiter = () => {
        clearTimeout(t)
        resolve(true)
      }
      const t = setTimeout(() => {
        e.life.idleWaiters = e.life.idleWaiters.filter((w) => w !== waiter)
        resolve(false)
      }, ms)
      t.unref()
      e.life.idleWaiters.push(waiter)
    })
  }

  private ensureRunning(e: AppEntry): Promise<AppProcess> {
    const L = e.life
    const blocked = this.host.blocker(e)
    if (blocked) throw new AppUnavailableError(blocked.reason)
    if (L.proc?.alive) return Promise.resolve(L.proc)
    if (L.starting) return L.starting

    const epoch = L.epoch
    const p = (async () => {
      const wait = L.retryAt - Date.now()
      if (wait > 0) await sleep(wait)
      if (L.epoch !== epoch || this.host.disposed()) throw new AppUnavailableError('The mini app changed or was stopped, so this start was abandoned')
      const usedPrior = L.verdict !== undefined
      const pipeId = ++this.pipeSeq
      L.stamp = folderFingerprint(e.dir)
      this.host.snapshot(e, L.stamp)
      let proc: AppProcess
      try {
        proc = await AppProcess.start({
          ...this.host.spawnSpec(e, pipeId),
          onSpawn: (spawned) => {
            this.remember(spawned)
            L.spawning = spawned
            if (this.host.disposed()) void spawned.stop(0, { awaitKill: false })
          },
        })
      } catch (err) {
        L.spawning = null
        if (L.epoch === epoch) {
          if (usedPrior) L.verdict = undefined
          this.fail(e, (err as Error).message)
          const started = err instanceof AppStartError ? err : null
          this.host.recordError(e, {
            kind: 'start',
            at: Date.now(),
            message: started?.head ?? (err as Error).message.split('\n')[0]!,
            stderr: started?.stderr ?? [],
            tool: null,
            args: null,
            runId: null,
          })
        }
        throw new AppUnavailableError(L.epoch === epoch ? (err as Error).message : 'The mini app changed or was stopped, so this start was abandoned')
      }
      if (L.spawning === proc) L.spawning = null
      if (L.epoch !== epoch || this.host.disposed()) {
        this.remember(proc)
        void proc.stop(this.host.timing.graceMs)
        throw new AppUnavailableError('The mini app changed or was stopped, so this start was abandoned')
      }
      this.remember(proc)
      L.verdict = proc.verdict() ?? L.verdict
      L.stamp = folderFingerprint(e.dir)
      L.loaded = L.stamp
      L.proc = proc
      L.pipeId = pipeId
      L.lastError = null
      L.revivedBySave = false
      this.readTools(e, proc)
      proc.onUnexpectedExit = (reason) => this.crashed(e, proc, reason)
      return proc
    })()
    L.starting = p
    this.host.appsChanged()
    const settled = () => {
      if (L.starting === p) L.starting = null
      this.host.appsChanged()
    }
    p.then(settled, settled)
    return p
  }

  readTools(e: AppEntry, proc: AppProcess): void {
    const kept: AppTool[] = []
    const warnings: string[] = []
    const drop = (why: string) => {
      warnings.push(`a tool was dropped — ${why}`)
      proc.log.note(`tool dropped: ${why}`)
    }
    const hookTools = new Set(Object.values(e.manifest?.uses.hooks ?? {}))
    for (const t of proc.tools) {
      const err = toolNameError(t.name)
      if (err) {
        drop(err)
        continue
      }
      const vis = visibilityOf(t)
      if (!vis.ok) {
        drop(vis.error)
        continue
      }
      kept.push({ tool: t, visibility: hookTools.has(t.name) ? [] : vis.visibility })
    }
    if (e.manifest?.home && !kept.some((t) => t.tool.name === e.manifest?.home)) {
      warnings.push(`the home tool (${e.manifest.home}) is not in the tool list`)
    }
    for (const [point, name] of Object.entries(e.manifest?.uses.hooks ?? {})) {
      if (!kept.some((t) => t.tool.name === name)) warnings.push(`the hook tool of ${point} (${name}) is not in the tool list`)
    }
    const forModel = (list: AppTool[] | null) =>
      list === null ? null : JSON.stringify(list.filter((t) => t.visibility.includes('model')).map((t) => t.tool))
    const before = forModel(e.life.known)
    e.life.tools = kept
    e.life.known = kept
    e.life.toolWarnings = warnings
    if (forModel(kept) !== before) this.host.appsChanged()
  }

  private fail(e: AppEntry, reason: string): void {
    const L = e.life
    L.failures += 1
    L.lastError = reason
    const where = this.host.label(e.ref)
    if (L.failures >= this.host.timing.maxFailures) {
      L.gaveUp = true
      L.gaveUpStamp = folderFingerprint(e.dir)
      this.host.appsChanged()
      console.error(`[mini apps] ${where} stopped after ${L.failures} consecutive failures: ${reason.split('\n')[0]}`)
    } else {
      L.retryAt = Date.now() + this.host.timing.backoffBaseMs * 2 ** (L.failures - 1)
      console.error(`[mini apps] ${where} failed (${L.failures}/${this.host.timing.maxFailures}): ${reason.split('\n')[0]}`)
    }
  }

  private crashed(e: AppEntry, proc: AppProcess, reason: string): void {
    const L = e.life
    if (L.proc !== proc) return
    L.proc = null
    L.tools = null
    if (L.busy) this.host.busyRecorded(e, null)
    L.busy = null
    this.clearIdle(e)
    if (Date.now() - proc.startedAt >= this.host.timing.stableMs) L.failures = 0
    this.fail(e, reason)
    this.host.recordError(e, { kind: 'crash', at: Date.now(), message: reason.split('\n')[0]!, stderr: proc.log.tailLines(), tool: null, args: null, runId: null })
    void proc.stop(0)
    this.host.appsChanged()
  }

  private remember(proc: AppProcess): void {
    for (const p of this.spawned) if (!p.alive) this.spawned.delete(p)
    this.spawned.add(proc)
  }

  async halt(e: AppEntry, why: string, opts: { graceMs?: number; awaitKill?: boolean; awaitTree?: boolean } = {}): Promise<void> {
    const L = e.life
    L.epoch += 1
    L.starting = null
    this.clearIdle(e)
    const proc = L.proc
    L.proc = null
    L.tools = null
    L.busy = null
    const spawning = L.spawning
    L.spawning = null
    const graceMs = opts.graceMs ?? this.host.timing.graceMs
    const stopping = spawning ? (spawning.log.note(`stopping while starting: ${why}`), spawning.stop(graceMs, { awaitKill: opts.awaitKill, awaitTree: opts.awaitTree })) : undefined
    if (!proc) return stopping
    this.host.appsChanged()
    proc.log.note(`stopping: ${why}`)
    proc.stoppedFor = why
    await Promise.all([proc.stop(graceMs, { awaitKill: opts.awaitKill, awaitTree: opts.awaitTree }), stopping])
  }

  armIdle(e: AppEntry): void {
    this.clearIdle(e)
    const L = e.life
    if (L.inflight > 0 || this.viewsOf(e) > 0 || !L.proc || this.busyReason(e) !== null) return
    L.idle = setTimeout(() => {
      L.idle = null
      if (L.inflight === 0 && this.viewsOf(e) === 0 && this.busyReason(e) === null) void this.halt(e, `idle for ${this.host.timing.idleMs}ms`)
    }, this.host.timing.idleMs)
    L.idle.unref()
  }

  busyReason(e: AppEntry): string | null {
    const L = e.life
    const b = L.busy
    if (!b || !e.manifest?.uses.background || !L.proc?.alive || b.pipeId !== L.pipeId) return null
    return b.reason
  }

  setBusy(e: AppEntry, pipeId: number, reason: string | null): string | null {
    if (!e.manifest?.uses.background) {
      return 'refused: this mini app does not declare "uses": { "background": "<what it does>" } in its manifest, so it cannot keep running with nothing open'
    }
    const L = e.life
    if (pipeId < L.pipeId) return "refused: this process is no longer the mini app's current one"
    const was = this.busyReason(e)
    L.busy = reason === null ? null : { pipeId, reason }
    this.host.busyRecorded(e, reason)
    const now = this.busyReason(e)
    if (now !== null) this.clearIdle(e)
    else this.armIdle(e)
    if (now !== was) this.host.appsChanged()
    return null
  }

  private viewsOf(e: AppEntry): number {
    return this.viewHolds.get(appKeyOf(e.ref)) ?? 0
  }

  async haltWhenDrained(e: AppEntry, why: string): Promise<void> {
    while (e.life.inflight > 0) await this.drain(e, 60_000)
    await this.halt(e, why)
  }

  clearIdle(e: AppEntry): void {
    if (e.life.idle) clearTimeout(e.life.idle)
    e.life.idle = null
  }

  retainView(e: AppEntry, ref: AppRef): () => void {
    const key = appKeyOf(e.ref)
    this.viewHolds.set(key, (this.viewHolds.get(key) ?? 0) + 1)
    this.clearIdle(e)
    let released = false
    return () => {
      if (released) return
      released = true
      const left = (this.viewHolds.get(key) ?? 1) - 1
      if (left > 0) this.viewHolds.set(key, left)
      else this.viewHolds.delete(key)
      const now = this.host.find(ref)
      if (now) this.armIdle(now)
    }
  }

  async stopAll(all: AppEntry[], { awaitTree = false }: { awaitTree?: boolean } = {}): Promise<void> {
    const how = { graceMs: 1_000, awaitKill: awaitTree, awaitTree }
    await Promise.allSettled([
      ...all.map((e) => this.halt(e, 'host shutting down', how)),
      ...[...this.spawned].map((p) => p.stop(how.graceMs, { awaitKill: how.awaitKill, awaitTree: how.awaitTree })),
    ])
    this.spawned.clear()
  }
}
