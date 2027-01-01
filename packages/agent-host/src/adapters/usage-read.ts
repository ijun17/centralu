import { raceTimeout } from '../timing.js'
import { isFromTheFuture } from '../kernel/usage-clock.js'
import type { LocalUsage, LocalUsageAsk } from './contract.js'

export type SoftReadOptions<T> = {
  read: () => Promise<T>
  fallback: () => T
  freshMs: number | ((tookMs: number) => number)
  failMs: number
  softMs: number
  settleMs?: number
  now?: () => number
  onFail?: (err: Error) => void
}

export type SoftAnswer<T> = { value: T; provisional: boolean }

export type SoftAsk<T> = { settle?: boolean; quiet?: boolean; seed?: { value: T; at: number }; onRun?: () => void }

export function softRead<T>(o: SoftReadOptions<T>): (ask?: SoftAsk<T>) => Promise<SoftAnswer<T>> {
  const now = o.now ?? Date.now
  const freshFor = (e: { tookMs: number }) => (typeof o.freshMs === 'function' ? o.freshMs(e.tookMs) : o.freshMs)
  let value: { at: number; v: T; tookMs: number } | null = null
  let failedAt: number | null = null
  let inflight: Promise<T> | null = null
  const kept = (t: number) => {
    if (value && isFromTheFuture(value.at, t)) value = null
    return value
  }
  const standIn = (): T => kept(now())?.v ?? o.fallback()

  const start = (onRun?: () => void): Promise<T> => {
    const began = now()
    if (!inflight) onRun?.()
    return (inflight ??= o
      .read()
      .then(
        (v) => {
          value = { at: now(), v, tookMs: now() - began }
          failedAt = null
          return v
        },
        (e: unknown) => {
          failedAt = now()
          o.onFail?.(e instanceof Error ? e : new Error(String(e)))
          return standIn()
        },
      )
      .finally(() => {
        inflight = null
      }))
  }

  return async (ask = {}) => {
    const t = now()
    kept(t)
    if (!value && ask.seed && !isFromTheFuture(ask.seed.at, t)) value = { at: ask.seed.at, v: ask.seed.value, tookMs: 0 }
    if (value && t - value.at < freshFor(value)) return { value: value.v, provisional: false }
    if (failedAt !== null && !isFromTheFuture(failedAt, t) && t - failedAt < o.failMs) return { value: standIn(), provisional: false }
    if (ask.quiet && (value || failedAt !== null)) return { value: standIn(), provisional: false }
    const run = start(ask.onRun)
    if (value && !ask.settle) return { value: value.v, provisional: true }
    const soft: SoftAnswer<T> = { value: value ? value.v : o.fallback(), provisional: true }
    return raceTimeout(run.then((v): SoftAnswer<T> => ({ value: v, provisional: false })), ask.settle ? (o.settleMs ?? 20_000) : o.softMs, soft)
  }
}

export function localUsageReader(o: SoftReadOptions<LocalUsage>): (ask?: LocalUsageAsk) => Promise<LocalUsage> {
  const read = softRead(o)
  return async (ask) => {
    const at = ask?.seed?.totals?.asOf
    const { value, provisional } = await read({ settle: ask?.settle, quiet: ask?.quiet, onRun: ask?.onRun, ...(ask?.seed && at !== undefined ? { seed: { value: ask.seed, at } } : {}) })
    return provisional ? { ...value, provisional: true } : value
  }
}
