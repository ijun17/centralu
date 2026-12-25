import { appKeyOf } from '@cc/protocol'
import type { MiniappLifecycle } from './miniapp-lifecycle.js'
import { resetLife, type MiniappEntry, type Blocker } from './miniapp-entry.js'
import { folderFingerprint } from '../found/fingerprint.js'
import type { MiniappRef } from '../rules/ref.js'
import type { RuntimeTiming } from './runtime-types.js'

export type ReflectHost = {
  readonly timing: RuntimeTiming
  disposed(): boolean
  readonly lifecycle: MiniappLifecycle
  find(ref: MiniappRef): MiniappEntry | undefined
  label(ref: MiniappRef): string
  blocker(e: MiniappEntry, opts?: { fresh?: boolean }): Blocker | null
  appsChanged(): void
  emitChanged(ref: MiniappRef): void
}

const LONGEST_WAIT_IN_QUIETS = 5

export class ChangeReflector {
  private quietTimers = new Map<string, { timer: NodeJS.Timeout; since: number }>()
  private reloading = new Map<string, Promise<boolean>>()

  constructor(private host: ReflectHost) {}

  dispose(): void {
    for (const { timer } of this.quietTimers.values()) clearTimeout(timer)
    this.quietTimers.clear()
  }

  folderChanged(e: MiniappEntry): void {
    if (!e.life.proc?.alive && !e.life.gaveUp) return
    const key = appKeyOf(e.ref)
    const ref = e.ref
    const quietMs = this.host.timing.reloadQuietMs
    const now = performance.now()
    const waiting = this.quietTimers.get(key)
    clearTimeout(waiting?.timer)
    const since = waiting?.since ?? now
    const timer = setTimeout(() => {
      this.quietTimers.delete(key)
      const life = this.host.find(ref)?.life
      void this.reloadIfChanged(ref, { startIfStopped: life?.gaveUp === true && !life.revivedBySave, why: 'the mini app folder changed' })
    }, Math.min(quietMs, since + LONGEST_WAIT_IN_QUIETS * quietMs - now))
    timer.unref()
    this.quietTimers.set(key, { timer, since })
  }

  reloadIfChanged(ref: MiniappRef, opts: { startIfStopped: boolean; why: string }): Promise<boolean> {
    const key = appKeyOf(ref)
    const running = this.reloading.get(key)
    if (running) return running
    const p = (async () => {
      const e = this.host.find(ref)
      if (!e || this.host.blocker(e, { fresh: true }) || this.host.disposed()) return false
      const L = e.life
      if (!opts.startIfStopped && !L.proc?.alive) return false
      if (L.stamp === null || folderFingerprint(e.dir) === L.stamp) return false
      if (L.gaveUp) L.revivedBySave = true
      while (L.inflight > 0) await this.host.lifecycle.drain(e, 60_000)
      if (this.host.find(ref) !== e || this.host.disposed()) return false
      const pid = L.proc?.child.pid
      L.proc?.log.note(`reloading: ${opts.why}`)
      void this.host.lifecycle.halt(e, opts.why)
      resetLife(L)
      this.host.appsChanged()
      try {
        await this.host.lifecycle.use(e, async () => {})
        console.error(`[mini apps] ${this.host.label(ref)} reloaded (${opts.why})${pid ? `, was pid ${pid}` : ''}`)
        this.host.emitChanged(ref)
      } catch (err) {
        console.error(`[mini apps] ${this.host.label(ref)} reload failed: ${(err as Error).message.split('\n')[0]}`)
      }
      return true
    })().finally(() => this.reloading.delete(key))
    this.reloading.set(key, p)
    return p
  }
}
