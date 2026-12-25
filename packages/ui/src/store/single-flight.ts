import type { Platform } from '@cc/platform/ports'
import type { StoreGet } from './state.js'

type Reading = { platform: Platform; again: boolean; done: Promise<void> }
const reading = new Map<string, Reading>()

export function coalescedRead<T>(
  key: string,
  get: StoreGet,
  read: (platform: Platform) => Promise<T>,
  apply: (value: T) => boolean | void,
): Promise<void> {
  const platform = get().platform
  if (!platform) return Promise.resolve()
  const running = reading.get(key)
  if (running?.platform === platform) {
    running.again = true
    return running.done
  }
  const mine: Reading = { platform, again: false, done: Promise.resolve() }
  reading.set(key, mine)
  mine.done = (async () => {
    try {
      do {
        mine.again = false
        try {
          const value = await read(platform)
          if (get().platform !== platform) return
          if (apply(value)) mine.again = true
        } catch {}
      } while (mine.again)
    } finally {
      if (reading.get(key) === mine) reading.delete(key)
    }
  })()
  return mine.done
}

export type Asking = <T>(answer: Promise<T>) => Promise<T | null>
type Load = { platform: Platform; answer: Promise<unknown> | null; done: Promise<void> }
const loads = new Map<string, Load>()

export function joinedLoad(key: string, platform: Platform, ownRead: boolean, load: (asking: Asking, replaced: () => boolean) => Promise<void>): Promise<void> {
  const running = loads.get(key)
  if (!ownRead && running?.answer && running.platform === platform) {
    return running.answer.then(
      () => running.done,
      () => joinedLoad(key, platform, ownRead, load),
    )
  }
  const mine: Load = { platform, answer: null, done: Promise.resolve() }
  loads.set(key, mine)
  const replaced = () => loads.get(key) !== mine
  mine.done = load((answer) => {
    const asked = answer.finally(() => (mine.answer = null))
    mine.answer = asked
    return asked.then((value) => (replaced() ? null : value))
  }, replaced).finally(() => {
    if (replaced()) return loads.get(key)?.done
    loads.delete(key)
  })
  return mine.done
}
