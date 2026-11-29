/**
 * How reading a tool's limits with a token from another tool's file can fail (#2459, #2462). One kind per way, one reason
 * per kind per reader (ux-writing.md §1); the answer degrades to the reason and never blocks the panel or a session
 */
export type LimitsFailureKind = 'no-token' | 'expired' | 'signed-out' | 'refused' | 'unreachable' | 'unreadable'

export type LimitsReasons = Readonly<Record<LimitsFailureKind, string>>

/**
 * `detail` goes to host.log only, and is built from fixed words, a status or an exit code: never the token or an answer.
 * The message is the reader's reason for the kind (`readWithReasons`), and the kind until then
 */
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

/** Turns what a read threw into its failure, writing host.log one line for each kind the first time it happens */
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

/**
 * `read` with each failure as its kind carrying the reader's reason, noted by `failureNoter`. A failure stands for a minute, as the host keeps an answer: each read reaches a sign-in store and
 * the network, so one that keeps failing is not made on every ask
 */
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
    // A clock set back makes it stale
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
