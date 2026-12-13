import { now as clock } from './clock.mjs'

export function freshCache({ ttlMs, max = Infinity, keep = () => true }) {
  const entries = new Map()
  const reads = new Map()
  const generations = new Map()
  const generationOf = (key) => generations.get(key) ?? 0
  return {
    async get(key, read, { fresh = false } = {}) {
      const hit = entries.get(key)
      if (!fresh && hit && clock() - hit.at < ttlMs) return hit.value
      const generation = generationOf(key)
      const pending = reads.get(key)
      if (pending && pending.generation === generation) return pending.promise
      const promise = read().then((value) => {
        if (keep(value) && generationOf(key) === generation) {
          entries.delete(key)
          entries.set(key, { at: clock(), value })
          while (entries.size > max) entries.delete(entries.keys().next().value)
        }
        return value
      })
      reads.set(key, { generation, promise })
      promise
        .finally(() => {
          if (reads.get(key)?.promise === promise) reads.delete(key)
        })
        .catch(() => {})
      return promise
    },
    forget(key) {
      entries.delete(key)
      generations.set(key, generationOf(key) + 1)
    },
  }
}
