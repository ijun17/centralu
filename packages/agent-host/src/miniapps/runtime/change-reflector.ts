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
  shown(ref: MiniappRef): boolean
  emitChanged(ref: MiniappRef): void
}

const QUIETS_BETWEEN_LOOKS = 5

export class ChangeReflector {
  private quietTimers = new Map<string, { timer: NodeJS.Timeout; since: number; unsettled: string | undefined }>()
  private reloading = new Map<string, Promise<boolean>>()

  constructor(private host: ReflectHost) {}

  dispose(): void {
    for (const { timer } of this.quietTimers.values()) clearTimeout(timer)
    this.quietTimers.clear()
  }

  folderChanged({ ref }: MiniappEntry): void {
    const waiting = this.quietTimers.get(appKeyOf(ref))
    clearTimeout(waiting?.timer)
    this.waitForQuiet(ref, waiting?.since ?? performance.now(), waiting?.unsettled)
  }

  private waitForQuiet(ref: MiniappRef, since: number, unsettled?: string): void {
    const key = appKeyOf(ref)
    const quietMs = this.host.timing.reloadQuietMs
    const leftMs = since + QUIETS_BETWEEN_LOOKS * quietMs - performance.now()
    const timer = setTimeout(() => {
      this.quietTimers.delete(key)
      const e = this.host.find(ref)
      if (!e || (!e.life.proc?.alive && !this.startsOnEdit(e))) return
      if (leftMs < quietMs) {
        const stamp = folderFingerprint(e.dir)
        if (stamp === e.life.stamp) return
        if (stamp !== unsettled) return this.waitForQuiet(ref, performance.now(), stamp)
      }
      void this.reloadIfChanged(ref, 'the mini app folder changed')
    }, Math.min(quietMs, leftMs))
    timer.unref()
    this.quietTimers.set(key, { timer, since, unsettled })
  }

  private startsOnEdit({ ref, life: L }: MiniappEntry): boolean {
    return L.gaveUp ? !L.revivedBySave : L.lastError === null && !L.starting && this.host.shown(ref)
  }

  reloadIfChanged(ref: MiniappRef, why: string): Promise<boolean> {
    const key = appKeyOf(ref)
    const running = this.reloading.get(key)
    if (running) return running
    const p = (async () => {
      const e = this.host.find(ref)
      if (!e || this.host.blocker(e, { fresh: true }) || this.host.disposed()) return false
      const L = e.life
      if (L.stamp === null) return false
      const stamp = folderFingerprint(e.dir)
      if (stamp === L.stamp) return false
      if (L.gaveUp) L.revivedBySave = true
      const callsRan = L.inflight > 0
      while (L.inflight > 0) await this.host.lifecycle.drain(e, 60_000)
      if (this.host.find(ref) !== e || this.host.disposed()) return false
      const pid = L.proc?.child.pid
      L.proc?.log.note(`reloading: ${why}`)
      void this.host.lifecycle.halt(e, why)
      resetLife(L)
      this.host.appsChanged()
      try {
        await this.host.lifecycle.use(e, async () => {}, callsRan ? undefined : stamp)
        console.error(`[mini apps] ${this.host.label(ref)} reloaded (${why})${pid ? `, was pid ${pid}` : ''}`)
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
