import { appKeyOf } from '@cc/protocol'
import type { AppLifecycle } from './app-lifecycle.js'
import { resetLife, type AppEntry, type Blocker } from './app-entry.js'
import { folderFingerprint } from './fingerprint.js'
import type { AppRef } from './ref.js'
import type { RuntimeTiming } from './runtime-types.js'

/** What reflecting changes asks of the runtime (`ExternalApps`) */
export type ReflectHost = {
  readonly timing: RuntimeTiming
  disposed(): boolean
  readonly lifecycle: AppLifecycle
  find(ref: AppRef): AppEntry | undefined
  label(ref: AppRef): string
  blocker(e: AppEntry, opts?: { fresh?: boolean }): Blocker | null
  appsChanged(): void
  /** "Changed" for an open screen: the app restarted on new code (`ExternalAppsDeps.emitChanged`) */
  emitChanged(ref: AppRef): void
}

/**
 * Reflecting a changed app folder (M4 C-4) — restarting an app on its new code once an edit goes
 * quiet, without ever cutting off a call in progress. Moved out of the runtime (`runtime.ts`) with its timers; the runtime tells it when a
 * scan saw a folder change (`folderChanged`) and when a person restored a version
 * (`reloadIfChanged`).
 */
export class ChangeReflector {
  /** Timers for reflecting changes (C-4) — per app name (`appKeyOf`). Carried over even when the manifest changes and a new entry is created */
  private quietTimers = new Map<string, NodeJS.Timeout>()
  /** A reflect in progress — an overlapping call waits on the same one */
  private reloading = new Map<string, Promise<boolean>>()

  constructor(private host: ReflectHost) {}

  dispose(): void {
    for (const t of this.quietTimers.values()) clearTimeout(t)
    this.quietTimers.clear()
  }

  /**
   * A scan saw that the app folder changed (C-4). This waits for things to go quiet after the last change, then reflects
   * it. This path restarts a running app, or one that gave up and was changed since
   * (#2487), once until it runs again; an app no one is using is never woken up by an edit (the performance budget).
   */
  folderChanged(e: AppEntry): void {
    const key = appKeyOf(e.ref)
    clearTimeout(this.quietTimers.get(key))
    const ref = e.ref
    const t = setTimeout(() => {
      this.quietTimers.delete(key)
      const found = this.host.find(ref)
      const revive = found !== undefined && found.life.gaveUp && !found.life.revivedBySave && folderFingerprint(found.dir) !== found.life.gaveUpStamp
      if (found && revive) found.life.revivedBySave = true
      void this.reloadIfChanged(ref, { startIfStopped: revive, why: 'the app folder changed and stayed quiet' })
    }, this.host.timing.reloadQuietMs)
    t.unref()
    this.quietTimers.set(key, t)
  }

  /**
   * If the folder differs from the last time it started, restarts with the current files — returns
   * true if it restarted.
   *
   * **A call in progress is never cut off.** This waits for it to finish (no cap — cutting it off is
   * worse). Stopped in the very same tick it finishes (see the comment on `drain`). Since a changed
   * folder means the author fixed something, an app stopped after failing repeatedly also gets another
   * chance (its count is cleared). Restarting re-reads the tool list, and a session is notified if the
   * agent-facing tools changed (immediately for Claude, from the next thread for Codex — same as A-5).
   * An open screen also receives "changed".
   */
  reloadIfChanged(ref: AppRef, opts: { startIfStopped: boolean; why: string }): Promise<boolean> {
    const key = appKeyOf(ref)
    const running = this.reloading.get(key)
    if (running) return running
    const p = (async () => {
      const e = this.host.find(ref)
      // A changed folder gives a stopped app another chance (below), so only what that cannot clear stops it here
      if (!e || this.host.blocker(e, { fresh: true }) || this.host.disposed()) return false
      const L = e.life
      if (L.stamp === null || folderFingerprint(e.dir) === L.stamp) return false
      if (!opts.startIfStopped && !L.proc?.alive) return false
      while (L.inflight > 0) await this.host.lifecycle.drain(e, 60_000)
      // The manifest changed and a new entry replaced this one, or it was removed, while waiting — a new entry starts through its own path
      if (this.host.find(ref) !== e || this.host.disposed()) return false
      const pid = L.proc?.child.pid
      L.proc?.log.note(`reloading: ${opts.why}`)
      void this.host.lifecycle.halt(e, opts.why)
      resetLife(L)
      this.host.appsChanged()
      try {
        await this.host.lifecycle.use(e, async () => {})
        console.error(`[apps] ${this.host.label(ref)} reloaded (${opts.why})${pid ? `, was pid ${pid}` : ''}`)
        this.host.emitChanged(ref)
      } catch (err) {
        // Failed to start — the reason is recorded both in the list (crashed) and in an error bundle. The building session's check reads that reason
        console.error(`[apps] ${this.host.label(ref)} reload failed: ${(err as Error).message.split('\n')[0]}`)
      }
      return true
    })().finally(() => this.reloading.delete(key))
    this.reloading.set(key, p)
    return p
  }
}
