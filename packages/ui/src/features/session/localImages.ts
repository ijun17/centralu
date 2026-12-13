import type { MessageImage } from '@cc/protocol/client'

export function localImagePath(src: string): string | null {
  const s = src.trim()
  if (!s || s.startsWith('//')) return null
  if (/^[a-z][a-z0-9+.-]+:/i.test(s) && !/^file:/i.test(s)) return null
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

const MAX_ENTRIES = 64
const MAX_BYTES = 96_000_000

type Entry = { promise: Promise<MessageImage>; bytes: number }
const cache = new Map<string, Entry>()
let cachedBytes = 0

export const localImageCounts = () => ({ entries: cache.size, kb: Math.round(cachedBytes / 1024) })

const keyOf = (sessionId: string, path: string) => `${sessionId}\u0000${path}`

function evict(): void {
  for (const [key, entry] of cache) {
    if (cache.size <= MAX_ENTRIES && cachedBytes <= MAX_BYTES) return
    cache.delete(key)
    cachedBytes -= entry.bytes
  }
}

export function loadReplyImage(
  ask: (sessionId: string, path: string) => Promise<MessageImage>,
  sessionId: string,
  path: string,
): Promise<MessageImage> {
  const key = keyOf(sessionId, path)
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return hit.promise
  }
  const entry: Entry = { promise: ask(sessionId, path), bytes: 0 }
  cache.set(key, entry)
  entry.promise.then(
    (r) => {
      if (cache.get(key) !== entry) return
      if (!r.ok && r.reason === 'not_found') {
        cache.delete(key)
        return
      }
      entry.bytes = r.ok ? r.data.length : 0
      cachedBytes += entry.bytes
      evict()
    },
    () => {
      if (cache.get(key) === entry) cache.delete(key)
    },
  )
  evict()
  return entry.promise
}

export function clearReplyImages(): void {
  cache.clear()
  cachedBytes = 0
}
