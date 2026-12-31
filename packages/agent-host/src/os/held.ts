import { sleep, sleepSync } from '../timing.js'
import { errnoCode } from './errors.js'

export const HELD_WAITS_MS: readonly number[] = [25, 50, 100, 200, 400, 800]

export const PLACE_MOVE_WAITS_MS: readonly number[] = [0, 2000, 4000]

const HELD_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'])

export const isHeld = (e: unknown): boolean => HELD_CODES.has(errnoCode(e) ?? '')

export type HeldRetry = (e: unknown, waitMs: number) => void

export type CannotClear = () => boolean

export function retryHeldSync<T>(op: () => T, wait: (ms: number) => void = sleepSync, retried?: HeldRetry, cannotClear?: CannotClear): T {
  for (let i = 0; ; i++) {
    try {
      return op()
    } catch (e) {
      const ms = HELD_WAITS_MS[i]
      if (ms === undefined || !isHeld(e) || cannotClear?.()) throw e
      retried?.(e, ms)
      wait(ms)
    }
  }
}

export async function retryHeld<T>(op: () => Promise<T>, wait: (ms: number) => Promise<void> = sleep, cannotClear?: CannotClear): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await op()
    } catch (e) {
      const ms = HELD_WAITS_MS[i]
      if (ms === undefined || !isHeld(e) || cannotClear?.()) throw e
      await wait(ms)
    }
  }
}
