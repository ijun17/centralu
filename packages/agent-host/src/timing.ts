import { setImmediate } from 'node:timers'

export const timeOfDay = (at: number | null | undefined): string => (typeof at === 'number' ? new Date(at).toTimeString().slice(0, 5) : 'an unknown time')

export const dayText = (at: number): string => new Date(at).toISOString().slice(0, 10)
export const minuteText = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

export function durationText(ms: number): string {
  const unit = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`
  if (ms === 0) return '0 seconds'
  if (ms < 1000) return unit(ms, 'millisecond')
  const s = Math.round(ms / 1000)
  if (s <= 180 && (s < 60 || s % 60 !== 0)) return unit(s, 'second')
  const min = Math.round(s / 60)
  return min <= 180 ? unit(min, 'minute') : unit(Math.round(min / 60), 'hour')
}

export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export function sleep(ms: number, signal?: AbortSignal, opts: { unref?: boolean } = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const why = () => (signal?.reason instanceof Error ? signal.reason : new Error(String(signal?.reason)))
    if (signal?.aborted) return reject(why())
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    if (opts.unref) timer.unref?.()
    function onAbort() {
      clearTimeout(timer)
      reject(why())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function unrefTimer(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
  const t = setTimeout(fn, ms)
  t.unref?.()
  return t
}

const LATE = Symbol('late')

export async function withTimeout<T>(p: Promise<T>, ms: number, label: string | ((ms: number) => string | Error) = 'A call'): Promise<T> {
  const first = await raceTimeout(p, ms, LATE)
  if (first !== LATE) return first
  const said = typeof label === 'string' ? `${label} did not finish within ${durationText(ms)}` : label(ms)
  throw typeof said === 'string' ? new Error(said) : said
}

export function raceTimeout<T, F>(p: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    p,
    new Promise<F>((resolve) => {
      timer = unrefTimer(() => setImmediate(() => resolve(fallback)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

export type Exiting = {
  once(event: 'exit', listener: () => void): unknown
  off(event: 'exit', listener: () => void): unknown
  readonly exitCode: number | null
  readonly signalCode?: NodeJS.Signals | null
}

export function waitForExit(proc: Exiting, ms: number): Promise<boolean> {
  if (proc.exitCode !== null || proc.signalCode != null) return Promise.resolve(true)
  let onExit = () => {}
  const exited = new Promise<boolean>((resolve) => proc.once('exit', (onExit = () => resolve(true))))
  return raceTimeout(exited, ms, false).finally(() => proc.off('exit', onExit))
}
