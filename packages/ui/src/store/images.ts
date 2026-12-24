import { useCallback, useSyncExternalStore } from 'react'
import { errorMessage, isRecord, type MessageImage, type MessageImageRefusal, type StoredMessage } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import { messagesToChat, type ChatItem } from './transcript.js'

export const IMAGE_CACHE_BYTES = 32 * 1024 * 1024

type Refused = MessageImageRefusal | 'gone' | 'failed' | 'undrawable'
export type ImageMissing = { ok: false; reason: Refused; message: string; file?: string }
export type ImageShown = { ok: true; url: string; file?: string } | ImageMissing | null
export type ImageAnswer = MessageImage | ImageMissing
export type ImageSize = { width: number; height: number }

export const UNDRAWABLE: ImageMissing = { ok: false, reason: 'undrawable', message: 'The window could not draw this image' }
const ASKED_AGAIN: ReadonlySet<Refused> = new Set(['not_found', 'failed'])

type Entry = { shown: ImageShown; blob: Blob | null; file?: string; reading: Promise<ImageMissing | null> | null; holders: Set<() => void> }

function blobOf(mime: string, base64: string): Blob | null {
  if (!mime.startsWith('image/')) return null
  try {
    const text = atob(base64)
    const bytes = new Uint8Array(text.length)
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
    return new Blob([bytes], { type: mime })
  } catch {
    return null
  }
}

export class ImageCache {
  private readonly entries = new Map<string, Entry>()
  private readonly sizes = new Map<string, ImageSize>()
  private bytes = 0

  constructor(private readonly limit = IMAGE_CACHE_BYTES) {}

  shown(key: string): ImageShown {
    const e = this.entries.get(key)
    if (e?.blob && !e.shown) e.shown = { ok: true, url: URL.createObjectURL(e.blob), file: e.file }
    return e?.shown ?? null
  }

  hold(key: string, changed: () => void): () => void {
    const e = this.newest(key)
    e.holders.add(changed)
    return () => {
      e.holders.delete(changed)
      queueMicrotask(() => {
        if (e.holders.size > 0 || this.entries.get(key) !== e) return
        this.newest(key)
        this.dropUnneeded(key, e)
        this.evict()
      })
    }
  }

  put(key: string, answer: ImageAnswer): void {
    const e = this.newest(key)
    if (e.blob) return
    e.blob = answer.ok ? blobOf(answer.mime, answer.data) : null
    e.file = answer.file
    e.shown = e.blob ? null : answer.ok ? UNDRAWABLE : answer
    this.bytes += e.blob?.size ?? 0
    for (const changed of e.holders) changed()
    this.dropUnneeded(key, e)
    this.evict(key)
  }

  want(key: string, read: () => Promise<ImageAnswer>): Promise<ImageMissing | null> {
    const e = this.newest(key)
    if (e.blob) return Promise.resolve(null)
    if (e.shown && !e.shown.ok && !ASKED_AGAIN.has(e.shown.reason)) return Promise.resolve(e.shown)
    e.reading ??= read()
      .catch((err: unknown): ImageMissing => ({ ok: false, reason: 'failed', message: errorMessage(err) }))
      .then((answer) => {
        e.reading = null
        this.put(key, answer)
        return answer.ok ? null : answer
      })
    return e.reading
  }

  measured(key: string, size: ImageSize): void {
    this.sizes.set(key, size)
  }

  sizeOf(key: string): ImageSize | undefined {
    return this.sizes.get(key)
  }

  counts(): Record<'entries' | 'kb' | 'shownKb', number> {
    const shown = [...this.entries.values()].reduce((n, e) => n + (e.holders.size > 0 ? (e.blob?.size ?? 0) : 0), 0)
    return { entries: this.entries.size, kb: Math.round(this.bytes / 1024), shownKb: Math.round(shown / 1024) }
  }

  private newest(key: string): Entry {
    const e: Entry = this.entries.get(key) ?? { shown: null, blob: null, reading: null, holders: new Set() }
    this.entries.delete(key)
    this.entries.set(key, e)
    return e
  }

  private revoke(e: Entry): void {
    if (!e.shown?.ok) return
    URL.revokeObjectURL(e.shown.url)
    e.shown = null
  }

  private dropUnneeded(key: string, e: Entry): void {
    if (e.holders.size > 0 || e.blob || e.reading) return
    if (!e.shown || e.shown.ok || ASKED_AGAIN.has(e.shown.reason)) this.entries.delete(key)
  }

  private evict(arrived?: string): void {
    for (const [key, e] of this.entries) {
      if (this.bytes <= this.limit) return
      if (e.holders.size > 0 || !e.blob || key === arrived) continue
      this.revoke(e)
      this.entries.delete(key)
      this.bytes -= e.blob.size
    }
  }
}

export const images = new ImageCache()

export function useHeldImage(key: string): ImageShown {
  const hold = useCallback((changed: () => void) => images.hold(key, changed), [key])
  const shown = () => images.shown(key)
  return useSyncExternalStore(hold, shown, shown)
}

export const storedImageKey = (sessionId: string, seq: number) => `row\u0000${sessionId}\u0000${seq}`
export const attachmentKey = (path: string) => `attachment\u0000${path}`

type Row = Pick<StoredMessage, 'kind' | 'seq' | 'payload'>
type RowImage = { key: string; mime: string; data: string }

const bytesIn = (key: string, v: unknown): RowImage[] =>
  isRecord(v) && typeof v.data === 'string' && v.data ? [{ key, mime: typeof v.mime === 'string' ? v.mime : '', data: v.data }] : []

function rowImages(sessionId: string, { kind, seq, payload }: Row): RowImage[] {
  if (kind === 'image') return bytesIn(storedImageKey(sessionId, seq), payload)
  const files: unknown = kind === 'text' && isRecord(payload) ? payload.attachments : null
  return Array.isArray(files) ? files.flatMap((a) => (isRecord(a) && typeof a.path === 'string' ? bytesIn(attachmentKey(a.path), a) : [])) : []
}

export function keepRowImages(sessionId: string, rows: readonly Row[]): void {
  const all = rows.flatMap((row) => rowImages(sessionId, row))
  let room = IMAGE_CACHE_BYTES
  const tooOld = all.findLastIndex(({ data }) => (room -= data.length * 0.75) < 0)
  for (const { key, mime, data } of all.slice(tooOld + 1)) images.put(key, { ok: true, mime, data })
}

export function rowsToChat(sessionId: string, rows: StoredMessage[]): ChatItem[] {
  keepRowImages(sessionId, rows)
  return messagesToChat(rows)
}

export async function readRowImage(platform: Platform, sessionId: string, seq: number, key: string): Promise<ImageAnswer> {
  const [row] = await platform.messages.load({ sessionId, limit: 1, beforeSeq: seq + 1 })
  const found = row?.seq === seq ? rowImages(sessionId, row).find((i) => i.key === key) : undefined
  if (found) return { ok: true, mime: found.mime, data: found.data }
  const note = isRecord(row?.payload) ? row.payload.note : undefined
  return { ok: false, reason: 'gone', message: typeof note === 'string' ? note : '' }
}
