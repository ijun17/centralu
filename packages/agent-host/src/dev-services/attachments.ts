import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { isSessionId, type Attachment } from '@cc/protocol'
import { dataRoot } from '../data-dir.js'
import { dataBytes, removeData } from './data-folder.js'
import { resolveExisting } from './fs.js'
import { rpcError } from '../kernel/rpc-error.js'
import { realOs } from '../os/real.js'

const root = () => join(dataRoot(), 'attachments')

function sessionDir(sessionId: string): string {
  if (!isSessionId(sessionId)) {
    throw rpcError(`Not a session id: ${sessionId}`)
  }
  return join(root(), sessionId)
}

const EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
}

export async function saveAttachment(
  sessionId: string,
  name: string,
  mime: string,
  dataBase64: string,
): Promise<Attachment> {
  const dir = sessionDir(sessionId)
  await mkdir(dir, { recursive: true })
  const ext = extname(name) || EXT[mime] || ''
  const file = join(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`)
  const buf = Buffer.from(dataBase64, 'base64')
  await writeFile(file, buf)
  return { kind: mime.startsWith('image/') ? 'image' : 'file', path: file, name, mime, bytes: buf.length }
}

async function attachmentPath(sessionId: string, path: string): Promise<string> {
  return resolveExisting(sessionDir(sessionId), basename(path))
}

export async function ownAttachmentPath(sessionId: string, path: string): Promise<string | null> {
  try {
    return realOs().paths.same(dirname(path), sessionDir(sessionId)) ? await attachmentPath(sessionId, path) : null
  } catch {
    return null
  }
}

export async function readAttachment(sessionId: string, path: string): Promise<string> {
  return (await readFile(await attachmentPath(sessionId, path))).toString('base64')
}

export async function clearAttachments(sessionId: string): Promise<void> {
  await removeData(sessionDir(sessionId))
}

export async function attachmentBytes(sessionId: string): Promise<number> {
  return dataBytes(sessionDir(sessionId))
}

const ATTACHMENTS_MAX_BYTES = 500 * 1048576

export async function sweepAttachments(maxBytes: number = ATTACHMENTS_MAX_BYTES): Promise<number> {
  const files: { path: string; size: number; mtime: number }[] = []
  let dirs: string[]
  try {
    dirs = await readdir(root())
  } catch {
    return 0
  }
  for (const d of dirs) {
    const dir = join(root(), d)
    const names = await readdir(dir).catch(() => [] as string[])
    for (const name of names) {
      const p = join(dir, name)
      const s = await lstat(p).catch(() => null)
      if (s?.isFile()) files.push({ path: p, size: s.size, mtime: s.mtimeMs })
    }
  }
  let total = files.reduce((a, f) => a + f.size, 0)
  if (total <= maxBytes) return 0
  files.sort((a, b) => a.mtime - b.mtime)
  let removed = 0
  for (const f of files) {
    if (total <= maxBytes) break
    if (!(await realOs().files.promises.rm(f.path, { force: true }).then(() => true, () => false))) continue
    total -= f.size
    removed++
  }
  return removed
}
