import type { AppProcess } from './app-process.js'
import { ERRORS_KEPT, errorBundle, type HeldErrorBundle } from './errors.js'

/**
 * Where an app's error bundles are kept (M4 C-6) — per app name (`appKeyOf`), most recent first.
 * The runtime records into it and answers from it (`ExternalApps.errors`); what a bundle holds is `errors.ts`.
 */

/**
 * How long it waits to capture stderr once more after a tool failure (C-6). The stack a thrown app
 * error carries goes to stderr, while the failure answer goes to stdout, and the order they arrive in
 * is not guaranteed. Since it is a pipe on the same machine, both arrive within a few milliseconds.
 */
const STDERR_SETTLE_MS = 150

export class ErrorLog {
  /** Kept across a manifest change (a new entry) */
  private bundles = new Map<string, HeldErrorBundle[]>()

  constructor(
    /** The list's "time of the last error" changed — the runtime announces it (see `record`) */
    private changed: () => void,
  ) {}

  errors(key: string): { latest: HeldErrorBundle | null; recent: HeldErrorBundle[] } {
    const recent = this.bundles.get(key) ?? []
    return { latest: recent[0] ?? null, recent }
  }

  /** The time of the most recent bundle, if any (the list's `lastErrorAt`) */
  lastAt(key: string): number | undefined {
    return this.bundles.get(key)?.[0]?.at
  }

  /**
   * Records one error bundle. Since a tool failure's answer can arrive before stderr does (two
   * separate pipes — a thrown stack goes over stderr, the failure answer over stdout), that process's
   * stderr is captured once more a little afterward.
   */
  record(key: string, app: string, b: Omit<HeldErrorBundle, 'text' | 'denied'> & { denied?: HeldErrorBundle['denied'] }, proc: AppProcess | null): void {
    const list = this.bundles.get(key) ?? []
    let bundle = errorBundle(app, proc ? { ...b, stderr: proc.log.tailLines() } : b)
    list.unshift(bundle)
    if (list.length > ERRORS_KEPT) list.length = ERRORS_KEPT
    this.bundles.set(key, list)
    // The list's `lastErrorAt` changed: for a tool failure this is the only signal, as a read-only call emits no "changed"
    this.changed()
    if (!proc) return
    setTimeout(() => {
      const i = list.indexOf(bundle)
      if (i < 0) return
      bundle = errorBundle(app, { ...b, stderr: proc.log.tailLines() })
      list[i] = bundle
    }, STDERR_SETTLE_MS).unref()
  }

  /**
   * An app that is gone (its folder or its project removed) takes its error bundles with it (#392). They are kept
   * across a manifest change, not across removal: each removed app that had failed left up to ten bundles of stderr
   * behind for the host's life. A folder put back starts with none, as a new app does.
   */
  forget(key: string): void {
    this.bundles.delete(key)
  }
}
