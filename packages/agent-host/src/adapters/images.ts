import { readFile, stat } from 'node:fs/promises'
import type { NormalizedEvent } from '@cc/protocol'
import { bytesText } from '../kernel/bytes-text.js'
import { asObj } from '../kernel/json-value.js'

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'])

const startsWith = (buf: Buffer, bytes: number[], at = 0): boolean => bytes.every((b, i) => buf[at + i] === b)

function gifReachesTrailer(buf: Buffer): boolean {
  const n = buf.length
  const at = (i: number): number => buf[i] ?? 0
  const table = (flags: number): number => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0)
  const skipSubBlocks = (from: number): number => {
    let i = from
    while (i < n && at(i) !== 0) i += at(i) + 1
    return i + 1
  }
  let i = 13 + table(at(10))
  while (i < n) {
    const b = at(i)
    if (b === 0x3b) return true
    if (b === 0x21) i = skipSubBlocks(i + 2)
    else if (b === 0x2c) i = skipSubBlocks(i + 11 + table(at(i + 9)))
    else return true
  }
  return false
}

export function sniffImage(buf: Buffer): { mime: string; complete: boolean } | null {
  const n = buf.length
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mime: 'image/png', complete: buf.lastIndexOf('IEND', n, 'latin1') >= 8 }
  }
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { mime: 'image/jpeg', complete: buf.lastIndexOf(Buffer.from([0xff, 0xd9])) > 2 }
  const head = buf.subarray(0, 6).toString('latin1')
  if (head === 'GIF87a' || head === 'GIF89a') return { mime: 'image/gif', complete: gifReachesTrailer(buf) }
  if (head.startsWith('RIFF') && buf.subarray(8, 12).toString('latin1') === 'WEBP') {
    return { mime: 'image/webp', complete: buf.readUInt32LE(4) + 8 <= n }
  }
  if (startsWith(buf, [0x42, 0x4d]) && n >= 26 && buf.readUInt32LE(6) === 0 && [12, 40, 52, 56, 64, 108, 124].includes(buf.readUInt32LE(14))) return { mime: 'image/bmp', complete: buf.readUInt32LE(2) <= n }
  return null
}

const SIGNATURES = [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0xff, 0xd8, 0xff], [...Buffer.from('GIF89a')], [...Buffer.from('RIFF')], [0x42, 0x4d]]

function judgeImage(buf: Buffer): { mime: string } | { note: string } | null {
  const seen = sniffImage(buf)
  if (seen?.complete) return { mime: seen.mime }
  if (seen || buf.length < 8 && SIGNATURES.some((sig) => buf.every((b, i) => i >= sig.length || b === sig[i]))) {
    return { note: `the file is cut short (${buf.length} bytes): it may still be being written` }
  }
  return null
}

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
