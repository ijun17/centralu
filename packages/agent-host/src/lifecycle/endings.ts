import { appendFileSync } from 'node:fs'
import { MAX_LOG_BYTES, rotateIfLarge } from '../log-file.js'

type Listener = (...args: unknown[]) => void
export type ProcessLike = {
  on(event: string, listener: Listener): unknown
  off(event: string, listener: Listener): unknown
  exit(code: number): void
}

export type Stdin = {
  readonly readableEnded?: boolean
  readonly destroyed?: boolean
  resume(): unknown
  on(event: 'end' | 'close' | 'error', listener: () => void): unknown
}

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
type Signal = (typeof SIGNALS)[number]

export const REPEAT_AFTER_MS = 1000

function deliberateRepeat(first: number, now: number): boolean {
  return now - first >= REPEAT_AFTER_MS
}

export function holdSignals(
  proc: ProcessLike,
  log: (line: string) => void,
  now: () => number = Date.now,
): { act(onSignal: () => void): void } {
  let pending: Signal | null = null
  let pendingAt = 0
  const hold = (sig: Signal) => {
    if (pending) {
      if (deliberateRepeat(pendingAt, now())) return proc.exit(1)
      return
    }
    pending = sig
    pendingAt = now()
    log(`[agent-host] ${sig} while starting; shutting down once started (send it again to stop now)`)
  }
  for (const sig of SIGNALS) proc.on(sig, hold as Listener)
  return {
    act(onSignal) {
      for (const sig of SIGNALS) {
        proc.on(sig, onSignal as Listener)
        proc.off(sig, hold as Listener)
      }
      if (pending) onSignal()
    },
  }
}

export function watchParent(enabled: boolean, stdin: Stdin, onGone: () => void): void {
  if (!enabled) return
  if (stdin.readableEnded || stdin.destroyed) return onGone()
  stdin.resume()
  stdin.on('end', onGone)
  stdin.on('close', onGone)
  stdin.on('error', onGone)
}

export function guardErrors(
  proc: ProcessLike,
  o: { record: (kind: string, err: unknown) => void; onCrash: (err: unknown) => void },
): void {
  proc.on('unhandledRejection', ((reason: unknown) => o.record('Unhandled rejection', reason)) as Listener)
  proc.on('uncaughtException', ((err: unknown) => {
    o.record('Uncaught exception', err)
    o.onCrash(err)
  }) as Listener)
}

export function crashRecorder(
  path: string,
  log: (line: string) => void,
  maxBytes: number = MAX_LOG_BYTES,
): (kind: string, err: unknown) => void {
  return (kind, err) => {
    const detail = (err as Error)?.stack ?? String(err)
    log(`[agent-host] ${kind} ${detail}`)
    try {
      rotateIfLarge(path, maxBytes)
      appendFileSync(path, `[${new Date().toISOString()}] ${kind}: ${detail}\n`)
    } catch {}
  }
}

export function wireEndings(o: {
  proc: ProcessLike
  signals: { act(onSignal: () => void): void }
  leave: () => void
  crashed: (err: unknown) => void
  force: (why: string) => void
  record: (kind: string, err: unknown) => void
  stdin: Stdin
  watchParent: boolean
  log: (line: string) => void
  now?: () => number
}): { stopAsked: () => void } {
  guardErrors(o.proc, { record: o.record, onCrash: o.crashed })
  let signalledAt: number | null = null
  const now = o.now ?? Date.now
  o.signals.act(() => {
    if (signalledAt !== null) {
      if (deliberateRepeat(signalledAt, now())) o.force('asked again while shutting down')
      return
    }
    signalledAt = now()
    o.leave()
  })
  watchParent(o.watchParent, o.stdin, () => {
    o.log('[agent-host] parent process exited; shutting down')
    o.leave()
  })
  return {
    stopAsked: () => o.leave(),
  }
}
