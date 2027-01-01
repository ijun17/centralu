import { bytesText } from '../kernel/bytes-text.js'
import { errnoCode } from '../os/errors.js'
import { expandHome } from '../os/rules.js'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, sep, win32, type PlatformPath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { IMAGE_PREVIEW_MAX_BYTES, type MessageFile, type MessageImage, type MessageImageRefusal } from '@cc/protocol'
import { DRIVE_PATH, walkLinks } from '../dev-services/link-walk.js'

const OPEN_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0)

const MESSAGE_IMAGE_KINDS = 'PNG, JPEG, GIF or WebP'

export function sniffImage(b: Uint8Array): string | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((x, k) => b[i + k] === x)
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (b.length >= 6 && at(0, 0x47, 0x49, 0x46, 0x38) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'image/gif'
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp'
  return null
}

export function writtenForms(written: string): string[] {
  const forms = new Set<string>([written])
  try {
    forms.add(encodeURI(written))
  } catch {}
  if (/^file:/i.test(written)) {
    try {
      forms.add(decodeURI(written))
    } catch {}
  }
  for (const form of [...forms]) {
    if (form.includes('(') || form.includes(')')) {
      forms.add(form.replace(/\(/g, '%28').replace(/\)/g, '%29'))
    }
  }
  return [...forms].filter((form) => form !== '')
}

const BEFORE = /[\s(<"'`]/
const AFTER = /(?:[.,:;!?…]*(?:$|[\s)>"'`”’」』）])|[。．！？、，：；])/y

function endsAt(text: string, end: number): boolean {
  AFTER.lastIndex = end
  return AFTER.test(text)
}

export function mentions(text: string, written: string): boolean {
  for (const form of writtenForms(written)) {
    let from = 0
    for (;;) {
      const i = text.indexOf(form, from)
      if (i < 0) break
      const end = i + form.length
      if ((i === 0 || BEFORE.test(text.charAt(i - 1))) && endsAt(text, end)) return true
      from = i + 1
    }
  }
  return false
}

export function resolveWrittenPath(
  written: string,
  cwd: string,
  home: string = homedir(),
  p: PlatformPath = sep === '\\' ? win32 : posix,
): string | null {
  const windows = p.sep === '\\'
  let abs: string
  if (/^file:/i.test(written)) {
    try {
      abs = fileURLToPath(written, { windows })
    } catch {
      return null
    }
  } else abs = expandHome(written, home, windows ? 'windows' : 'posix') ?? p.resolve(cwd, written)
  if (windows && abs.startsWith('\\\\')) return null
  return abs
}

const refuse = (reason: MessageImageRefusal, message: string, file?: string): MessageImage =>
  file === undefined ? { ok: false, reason, message } : { ok: false, reason, message, file }

export async function readMessageImage(abs: string, max: number = IMAGE_PREVIEW_MAX_BYTES): Promise<MessageImage> {
  const windows = sep === '\\'
  if (windows) {
    const walk = await walkLinks(abs)
    if (!walk.ok && walk.reason === 'elsewhere') return refuse('not_found', `${abs} leads to ${walk.why}, which is not on this machine`)
    if (!walk.ok) return refuse('unreadable', `Centralu cannot check where ${abs} leads: ${walk.why}`)
  }
  let file: string
  try {
    file = await realpath(abs)
  } catch (e) {
    const code = errnoCode(e)
    if (code === 'EACCES' || code === 'EPERM') return refuse('unreadable', `Centralu may not read ${abs}`)
    return refuse('not_found', `There is no file at ${abs}`)
  }
  if (windows && !DRIVE_PATH.test(file)) return refuse('not_found', `${abs} leads to ${file}, which is not on this machine`)
  let handle
  try {
    handle = await open(file, OPEN_FLAGS)
  } catch (e) {
    const code = errnoCode(e)
    if (code === 'EACCES' || code === 'EPERM') return refuse('unreadable', `Centralu may not read ${file}`, file)
    return refuse('not_found', `${file} changed or went away while it was being opened`)
  }
  try {
    const info = await handle.stat()
    if (info.isDirectory()) return refuse('not_an_image', `${file} is a folder, not an image`, file)
    if (!info.isFile()) return refuse('not_an_image', `${file} is not a regular file`, file)
    if (info.size > max) {
      return refuse('too_large', `The image is ${bytesText(info.size)}; a reply shows images up to ${bytesText(max)}`, file)
    }
    const buf = Buffer.allocUnsafe(Math.min(info.size, max) + 1)
    let total = 0
    while (total < buf.length) {
      const { bytesRead } = await handle.read(buf, total, buf.length - total, total)
      if (bytesRead === 0) break
      total += bytesRead
    }
    if (total > max) return refuse('too_large', `The image is over ${bytesText(max)}; a reply shows images up to ${bytesText(max)}`, file)
    const bytes = buf.subarray(0, total)
    const mime = sniffImage(bytes)
    if (!mime) return refuse('not_an_image', `${file} is not a ${MESSAGE_IMAGE_KINDS} image`, file)
    return { ok: true, mime, data: bytes.toString('base64'), file }
  } finally {
    await handle.close()
  }
}

export function stripFileLocation(written: string): string | null {
  if (/^file:/i.test(written)) {
    const hashAt = written.indexOf('#')
    const base = hashAt >= 0 ? written.slice(0, hashAt) : written
    const stripped = base.replace(/:\d+(?::\d+)?$/, '')
    if (!stripped || stripped === base || /^file:\/\/(?:\/|localhost\/)[A-Za-z]:?$/i.test(stripped)) return null
    return stripped
  }
  if (/^[A-Za-z]:\d+(?::\d+)?$/.test(written)) return null
  const stripped = written.replace(/(?:#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|:\d+(?::\d+)?)$/i, '')
  if (!stripped || stripped === written || /^[A-Za-z]:$/.test(stripped) || stripped === '~') return null
  return stripped
}

export async function resolveMessageFile(abs: string): Promise<MessageFile> {
  const windows = sep === '\\'
  if (windows) {
    const walk = await walkLinks(abs)
    if (!walk.ok && walk.reason === 'elsewhere') {
      return { ok: false, reason: 'not_found', message: `${abs} leads to ${walk.why}, which is not on this machine` }
    }
    if (!walk.ok) return { ok: false, reason: 'unreadable', message: `Centralu cannot check where ${abs} leads: ${walk.why}` }
  }
  let file: string
  try {
    file = await realpath(abs)
  } catch (e) {
    const code = errnoCode(e)
    if (code === 'EACCES' || code === 'EPERM') return { ok: false, reason: 'unreadable', message: `Centralu may not inspect ${abs}` }
    return { ok: false, reason: 'not_found', message: `There is no file or folder at ${abs}` }
  }
  if (windows && !DRIVE_PATH.test(file)) {
    return { ok: false, reason: 'not_found', message: `${abs} leads to ${file}, which is not on this machine` }
  }
  if (file === '/' || /^[A-Za-z]:[\\/]?$/.test(file)) {
    return { ok: false, reason: 'unreadable', message: `${file} is a root folder and cannot be revealed` }
  }
  return { ok: true, file }
}
