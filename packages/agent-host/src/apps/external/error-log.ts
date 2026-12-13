import type { AppProcess } from './app-process.js'
import { ERRORS_KEPT, errorBundle, type HeldErrorBundle } from './errors.js'

const STDERR_SETTLE_MS = 150

export class ErrorLog {
  private bundles = new Map<string, HeldErrorBundle[]>()

  constructor(
    private changed: () => void,
  ) {}

  errors(key: string): { latest: HeldErrorBundle | null; recent: HeldErrorBundle[] } {
    const recent = this.bundles.get(key) ?? []
    return { latest: recent[0] ?? null, recent }
  }

  lastAt(key: string): number | undefined {
    return this.bundles.get(key)?.[0]?.at
  }

  record(key: string, app: string, b: Omit<HeldErrorBundle, 'text' | 'denied'> & { denied?: HeldErrorBundle['denied'] }, proc: AppProcess | null): void {
    const list = this.bundles.get(key) ?? []
    let bundle = errorBundle(app, proc ? { ...b, stderr: proc.log.tailLines() } : b)
    list.unshift(bundle)
    if (list.length > ERRORS_KEPT) list.length = ERRORS_KEPT
    this.bundles.set(key, list)
    this.changed()
    if (!proc) return
    setTimeout(() => {
      const i = list.indexOf(bundle)
      if (i < 0) return
      bundle = errorBundle(app, { ...b, stderr: proc.log.tailLines() })
      list[i] = bundle
    }, STDERR_SETTLE_MS).unref()
  }

  forget(key: string): void {
    this.bundles.delete(key)
  }
}
