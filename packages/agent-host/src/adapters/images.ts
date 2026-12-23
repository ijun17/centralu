import { readFile, stat } from 'node:fs/promises'
import type { NormalizedEvent } from '@cc/protocol'
import { bytesText } from '../kernel/bytes-text.js'
import { judgeImage } from '../dev-services/image-bytes.js'
import { asObj } from '../kernel/json-value.js'

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'])

export const IMAGE_MAX_BYTES = 8 * 1048576

type ImageEvent = Extract<NormalizedEvent, { type: 'message_image' }>

const tooLarge = (bytes: number): string => `too large (${bytesText(bytes)})`

export function inlineImageEvent(sessionId: string, mime: string, data: string): ImageEvent {
  const bytes = Math.floor((data.length * 3) / 4)
  if (bytes > IMAGE_MAX_BYTES) return { type: 'message_image', sessionId, mime, data: '', note: tooLarge(bytes) }
  const judged = judgeImage(Buffer.from(data, 'base64'))
  if (judged && 'note' in judged) return undrawnImageEvent(sessionId, judged.note)
  return { type: 'message_image', sessionId, mime: judged?.mime ?? (mime || 'image/png'), data }
}

export function undrawnImageEvent(sessionId: string, note: string): ImageEvent {
  return { type: 'message_image', sessionId, mime: '', data: '', note }
}

export function mcpImageEvents(sessionId: string, content: unknown): NormalizedEvent[] {
  if (!Array.isArray(content)) return []
  const out: NormalizedEvent[] = []
  for (const raw of content) {
    const part = asObj(raw)
    if (part.type !== 'image') continue
    const data = typeof part.data === 'string' ? part.data : ''
    const mime = typeof part.mimeType === 'string' ? part.mimeType : ''
    out.push(data ? inlineImageEvent(sessionId, mime, data) : undrawnImageEvent(sessionId, 'the tool sent it with no data'))
  }
  return out
}

function readFailure(err: unknown): string {
  const code = asObj(err).code
  if (code === 'ENOENT') return 'the file is gone'
  if (code === 'EACCES' || code === 'EPERM') return 'no permission to read it'
  if (code === 'EISDIR') return 'it is a folder'
  return typeof code === 'string' ? `the system refused the read (${code})` : 'the read failed'
}

export async function imageEventFromDisk(
  sessionId: string,
  path: string,
  maxBytes: number = IMAGE_MAX_BYTES,
): Promise<NormalizedEvent> {
  const read = await readImageFile(path, maxBytes)
  return 'note' in read ? { ...undrawnImageEvent(sessionId, read.note), path } : { type: 'message_image', sessionId, ...read, path }
}

export async function readImageFile(path: string, maxBytes: number = IMAGE_MAX_BYTES): Promise<{ mime: string; data: string } | { note: string }> {
  const file = path.split(/[\\/]/).pop() ?? path
  const ext = file.includes('.') ? file.slice(file.lastIndexOf('.') + 1).toLowerCase() : ''
  try {
    const s = await stat(path)
    if (s.size > maxBytes) return { note: tooLarge(s.size) }
    const buf = await readFile(path)
    const seen = judgeImage(buf)
    if (!seen) return { note: !ext ? 'the file is not a picture' : IMAGE_EXTENSIONS.has(ext) ? `the file is not a valid .${ext} image` : `the .${ext} format cannot be shown` }
    if ('note' in seen) return { note: seen.note }
    return { mime: seen.mime, data: buf.toString('base64') }
  } catch (err) {
    return { note: readFailure(err) }
  }
}
