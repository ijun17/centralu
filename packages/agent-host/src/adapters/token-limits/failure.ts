export type LimitsFailureKind = 'no-token' | 'expired' | 'signed-out' | 'refused' | 'unreachable' | 'unreadable'

export type LimitsReasons = Readonly<Record<LimitsFailureKind, string>>

export class LimitsFailure extends Error {
  constructor(
    readonly kind: LimitsFailureKind,
    readonly detail: string,
    reason?: string,
  ) {
    super(reason ?? kind)
  }
}

const FAILURE_STANDS_MS = 60_000

export type ReadDeps = { log(line: string): void; now(): number }

export function failureNoter(name: string, what: string, log: ReadDeps['log']): (e: unknown) => LimitsFailure {
  const logged = new Set<LimitsFailureKind>()
  return (e) => {
    const failure = e instanceof LimitsFailure ? e : new LimitsFailure('unreadable', e instanceof Error ? e.name : 'failed')
    if (!logged.has(failure.kind)) {
      logged.add(failure.kind)
      log(`[usage] ${name}: ${what} not read (${failure.kind}: ${failure.detail})`)
    }
    return failure
  }
}

export function readWithReasons<T, A extends unknown[] = []>(
  name: string,
  reasons: LimitsReasons,
  deps: ReadDeps,
  read: (now: number, ...args: A) => Promise<T>,
): (...args: A) => Promise<T> {
  const noted = failureNoter(name, 'limits', (line) => deps.log(line))
  let failed: { failure: LimitsFailure; at: number } | null = null
  return async (...args) => {
    const now = deps.now()
    if (failed && failed.at <= now && now - failed.at < FAILURE_STANDS_MS) throw failed.failure
    failed = null
    try {
      return await read(now, ...args)
    } catch (e) {
      const caught = noted(e)
      const failure = new LimitsFailure(caught.kind, caught.detail, reasons[caught.kind])
      failed = { failure, at: now }
      throw failure
    }
  }
}
