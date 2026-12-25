import { bytesText } from '../kernel/bytes-text.js'
import { isObj } from '../kernel/json-value.js'
import { errnoCode, isMissing } from '../os/errors.js'
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, readlink, realpath, stat, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { folderNameError, IMAGE_PREVIEW_MAX_BYTES, wireBaseName, wireJoin, type FsEntry, type FsFile } from '@cc/protocol'
import { assertCreatePath, assertExistingPath, assertInside, canonicalPath, insideOnDisk, MissingPathError, pathParts, UnsafePathError } from './path-guard.js'
import { gitIn, type GitAt, type GitIn } from './git-exec.js'
import { clonesFiles, familyOf, HOST_PLATFORM, traitsFor, type Platform } from '../os.js'
import { folderOverOther } from '../os/copy.js'
import { realOs } from '../os/real.js'
import { retarget } from '../os/rules.js'
import { rpcError } from '../kernel/rpc-error.js'

export type { FsEntry, FsFile }

const MAX_TEXT = 2_000_000
const MAX_IMAGE_PREVIEW = IMAGE_PREVIEW_MAX_BYTES
const READ_TEXT_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW

const IMAGE_MIMES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
}

export function imageMime(path: string): string | undefined {
  return IMAGE_MIMES[extname(path).slice(1).toLowerCase()]
}

export function safeJoin(root: string, rel: string): string {
  assertInside(resolve(root), resolve(root, rel))
  return join(resolve(root), ...pathParts(root, rel))
}

function fail(message: string): never {
  throw rpcError(message)
}

export function baseName(path: string): string {
  const name = wireBaseName(path)
  if (!name || name === '.' || name === '..') fail(`Not a file name: ${path || '(empty)'}`)
  if (basename(name) !== name) fail(`Not a file name: ${path}`)
  return name
}

export function moveTarget(from: string, toDir: string): string {
  return wireJoin(toDir, baseName(from))
}

export async function moveEntry(root: string, from: string, toDir: string): Promise<{ path: string; moved: boolean }> {
  const src = safeJoin(root, from)
  await assertExistingPath(root, from)
  if (src === resolve(root)) fail('Cannot move the project itself')
  const rel = moveTarget(from, toDir)
  const dst = safeJoin(root, rel)
  await assertExistingPath(root, toDir)
  const dstState = await assertCreatePath(root, rel)
  if (src === dst) return { path: rel, moved: false }
  if (!realOs().paths.same(src, dst) && insideOnDisk(src, dst)) fail(`Cannot move ${baseName(from)} into itself`)
  if (dstState.exists) fail(`${rel} already exists — nothing was moved`)
  await realOs().files.promises.rename(src, dst)
  return { path: rel, moved: true }
}

export async function importFile(
  root: string,
  toDir: string,
  name: string,
  data: Buffer,
  platform: Platform = HOST_PLATFORM,
): Promise<{ path: string }> {
  const base = baseName(name)
  if (traitsFor(platform).hasWindowsFileNames) {
    const why = folderNameError(base, true)
    if (why) fail(why)
  }
  const rel = wireJoin(toDir, base)
  const dst = safeJoin(root, rel)
  const dirInfo = await assertExistingPath(root, toDir)
  await assertCreatePath(root, rel)
  if (!dirInfo.isDirectory()) fail(`${toDir || '.'} is not a folder`)
  await writeFile(dst, data, { flag: 'wx' }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'EEXIST') fail(`${rel} already exists — nothing was written`)
    throw e
  })
  return { path: rel }
}

export async function resolveExisting(root: string, rel: string): Promise<string> {
  const abs = safeJoin(root, rel)
  const rootReal = await realpath(root)
  const expected = await assertExistingPath(root, rel)
  const canonical = await realpath(abs)
  assertInside(rootReal, canonical)
  const current = await lstat(canonical, { bigint: true })
  if (current.isSymbolicLink() || current.dev !== expected.dev || current.ino !== expected.ino) {
    throw new UnsafePathError('Path changed while resolving the file')
  }
  return canonical
}

export async function resolveEntry(root: string, rel: string): Promise<string> {
  const parts = pathParts(root, rel)
  const name = parts.at(-1)
  if (name === undefined) throw new UnsafePathError(PROJECT_FOLDER_ITSELF)
  if (name === '..') throw new UnsafePathError('Path is outside the project')
  const parentRel = wireJoin(...parts.slice(0, -1))
  const parent = await resolveExisting(root, parentRel)
  const parentInfo = await stat(parent, { bigint: true })
  if (!parentInfo.isDirectory()) throw new UnsafePathError(`${parentRel || '.'} is not a folder`)
  const entry = join(parent, name)
  await lstat(entry).catch((error: unknown) => {
    if (isMissing(error)) throw new MissingPathError(rel)
    throw error
  })
  if (!realOs().paths.inside(parent, entry) || entry === parent) throw new UnsafePathError('Path is outside the project')
  return entry
}

export async function resolveTarget(root: string, rel: string): Promise<string> {
  const target = await resolveExisting(root, rel)
  if (target === (await realpath(root))) throw new UnsafePathError(PROJECT_FOLDER_ITSELF)
  return target
}

const PROJECT_FOLDER_ITSELF = 'That is the project folder itself, not an entry in it'

export async function resolveProjectFolder(root: string): Promise<string> {
  const folder = await realpath(root)
  if (!(await stat(folder)).isDirectory()) throw new UnsafePathError('The project folder is not a folder')
  return folder
}

async function ignoredIn(g: GitIn, names: string[], dir: string): Promise<Set<string>> {
  if (names.length === 0) return new Set()
  const rel = relative(g.cwd, dir).replaceAll(sep, '/')
  const input = names.map((n) => wireJoin(rel, n)).join('\0')
  let stdout: string
  try {
    stdout = await g.run(['check-ignore', '--stdin', '-z'], { input })
  } catch (e) {
    stdout = isObj(e) && typeof e.stdout === 'string' ? e.stdout : ''
  }
  const set = new Set<string>()
  for (const path of stdout.split('\0')) {
    const name = wireBaseName(path)
    if (name) set.add(name)
  }
  return set
}

export async function listDir(at: GitAt, rel: string): Promise<FsEntry[]> {
  const g = gitIn(at)
  const root = g.cwd
  const dir = safeJoin(root, rel)
  const dirInfo = await assertExistingPath(root, rel)
  if (!dirInfo.isDirectory()) fail(`${rel || '.'} is not a folder`)
  const entries = await readdir(dir, { withFileTypes: true })
  const visible = entries.filter((e) => e.name !== '.git')
  const ignored = await ignoredIn(g, visible.map((e) => e.name), dir)

  return visible
    .map((e) => ({
      name: e.name,
      path: wireJoin(rel, e.name),
      isDir: e.isDirectory(),
      ignored: ignored.has(e.name),
    }))
    .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
}

export async function isFileIn(root: string, rel: string): Promise<boolean> {
  try {
    return (await stat(await resolveExisting(root, rel))).isFile()
  } catch {
    return false
  }
}

export async function readTextFile(root: string, rel: string): Promise<FsFile> {
  const file = await resolveExisting(root, rel)
  const pathInfo = await stat(file, { bigint: true })
  if (!pathInfo.isFile()) fail('Path is not a regular file')

  const handle = await open(file, READ_TEXT_FLAGS)
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile()) fail('Path is not a regular file')
    if (opened.dev !== pathInfo.dev || opened.ino !== pathInfo.ino) {
      throw new UnsafePathError('Path changed while opening the file')
    }
    const size = Number(opened.size)

    const mime = imageMime(rel)
    if (mime && mime !== 'image/svg+xml' && size > MAX_IMAGE_PREVIEW) {
      return {
        text: '',
        truncated: false,
        binary: true,
        bytes: size,
        previewError: `Image is too large to preview (${bytesText(size)}; limit is ${bytesText(MAX_IMAGE_PREVIEW)})`,
      }
    }

    const readLimit = mime && mime !== 'image/svg+xml' ? MAX_IMAGE_PREVIEW : MAX_TEXT
    const buf = Buffer.allocUnsafe(Math.min(size, readLimit) + 1)
    let total = 0
    while (total < buf.length) {
      const { bytesRead } = await handle.read(buf, total, buf.length - total, total)
      if (bytesRead === 0) break
      total += bytesRead
    }
    const bytes = buf.subarray(0, total)

    if (mime) {
      if (mime === 'image/svg+xml') {
        const truncated = total > MAX_TEXT
        return {
          text: (truncated ? bytes.subarray(0, MAX_TEXT) : bytes).toString('utf8'),
          truncated,
          binary: false,
          bytes: size,
          image: { mime, data: bytes.toString('base64') },
        }
      }
      return { text: '', truncated: false, binary: true, bytes: size, image: { mime, data: bytes.toString('base64') } }
    }

    const head = bytes.subarray(0, 8000)
    if (head.includes(0)) return { text: '', truncated: false, binary: true, bytes: size }

    const truncated = total > MAX_TEXT
    return {
      text: (truncated ? bytes.subarray(0, MAX_TEXT) : bytes).toString('utf8'),
      truncated,
      binary: false,
      bytes: size,
    }
  } finally {
    await handle.close()
  }
}
export async function copyTree(
  src: string,
  dst: string,
  { clone = cloneTree, links = { from: src, to: dst } }: CopyTreeOptions = {},
): Promise<void> {
  const existed = await lstat(dst).then(
    () => true,
    () => false,
  )
  if (await clone(src, dst)) return
  if (!existed) await realOs().files.promises.rm(dst, { recursive: true, force: true })
  if (!traitsFor().cpKeepsLinks) return copyTreeWindows(src, dst, links)
  await realOs().files.promises.cp(src, dst, { recursive: true, verbatimSymlinks: true, links })
}

export type CopyTreeOptions = {
  clone?: (src: string, dst: string) => Promise<boolean>
  links?: { from: string; to: string }
}

async function copyTreeWindows(src: string, dst: string, links: { from: string; to: string }): Promise<void> {
  const from = canonicalPath(links.from)
  const to = canonicalPath(links.to)
  const top = await lstat(src)
  const kind = (e: { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }): CopyKind =>
    e.isSymbolicLink() ? 'link' : e.isDirectory() ? 'folder' : e.isFile() ? 'file' : 'other'
  const pending: { source: string; target: string; kind: CopyKind; depth: number }[] = [
    { source: src, target: dst, kind: kind(top), depth: 0 },
  ]
  const walked = new Set<string>()
  let entries = 0
  while (pending.length > 0) {
    const item = pending.pop()
    if (!item) break
    const { source, target, kind: what, depth } = item
    if (++entries > MAX_COPY_ENTRIES) throw new Error(`more than ${MAX_COPY_ENTRIES} entries in ${src}; the copy stopped`)
    if (what === 'link') {
      const left = await copyLinkWindows(source, target, from, to)
      if (left) console.error(`[copy] link left out (${left}): ${source}`)
    } else if (what === 'folder') {
      if (depth > MAX_COPY_DEPTH) throw new Error(`${source} is more than ${MAX_COPY_DEPTH} folders deep; the copy stopped`)
      const real = await realpath(source)
      if (walked.has(real)) {
        console.error(`[copy] folder left out (already copied from ${real}): ${source}`)
        continue
      }
      walked.add(real)
      if (await isLink(target)) throw folderOverOther(source, target)
      await mkdir(target, { recursive: true })
      for (const entry of await readdir(source, { withFileTypes: true })) {
        pending.push({ source: join(source, entry.name), target: join(target, entry.name), kind: kind(entry), depth: depth + 1 })
      }
    } else if (what === 'file') {
      await clearLink(target)
      await copyFile(source, target)
    }
  }
}

const isLink = (path: string): Promise<boolean> =>
  lstat(path).then(
    (s) => s.isSymbolicLink(),
    (e: unknown) => {
      if (isMissing(e)) return false
      throw e
    },
  )

async function clearLink(path: string): Promise<void> {
  if (await isLink(path)) await realOs().files.promises.rm(path, { force: true })
}

type CopyKind = 'link' | 'folder' | 'file' | 'other'

const MAX_COPY_ENTRIES = 2_000_000
const MAX_COPY_DEPTH = 256

async function copyLinkWindows(source: string, target: string, from: string, to: string): Promise<string | null> {
  const written = await readlink(source).catch(() => null)
  if (written === null) return 'its target cannot be read'
  const real = canonicalPath(resolve(dirname(source), written))
  const there = insideOnDisk(from, real) ? retarget(real, { from, to }, 'windows') : null
  if (there === null) return `points outside ${from}`
  await clearLink(target)
  const folder = await stat(real).then(
    (s) => s.isDirectory(),
    () => true,
  )
  if (!isAbsolute(written)) {
    try {
      await symlink(written, target, folder ? 'dir' : 'file')
      return null
    } catch (e) {
      if (errnoCode(e) !== 'EPERM') throw e
    }
  }
  if (folder) await symlink(there, target, 'junction')
  else await copyFile(real, target)
  return null
}

async function cloneTree(src: string, dst: string): Promise<boolean> {
  if (!clonesFiles()) return false
  return new Promise<boolean>((done) => {
    const p = spawn('/bin/cp', ['-Rc', src, dst], { stdio: 'ignore', windowsHide: true })
    p.on('error', () => done(false))
    p.on('close', (code) => done(code === 0))
  })
}

export async function prepareCopyTarget(root: string, rel: string): Promise<string> {
  const parts = pathParts(root, rel)
  for (let i = 1; i < parts.length; i++) {
    const branch = parts.slice(0, i).join(sep)
    if (!(await assertCreatePath(root, branch)).exists) await mkdir(join(root, branch))
  }
  await assertCreatePath(root, parts.join(sep))
  return join(root, ...parts)
}

export async function dropEscapingLinks(root: string, start: string, from?: string): Promise<string[]> {
  const rootReal = await realpath(root)
  const startReal = await realpath(start)
  assertInside(rootReal, startReal)
  const fromReal = from === undefined ? null : await realpath(from).catch(() => null)

  const removed: string[] = []
  const stack = [startReal]
  while (stack.length > 0) {
    const dir = stack.pop()
    if (dir === undefined) break
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const abs = join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        const target = await linkTarget(abs)
        if (insideOnDisk(rootReal, target)) continue
        await realOs().files.promises.rm(abs, { force: true })
        const there = fromReal === null || !insideOnDisk(fromReal, target) ? null : retarget(target, { from: fromReal, to: rootReal }, familyOf())
        const kind = there !== null && (await stat(there).then((s) => s.isDirectory(), () => false)) ? 'junction' : undefined
        if (there === null || !(await symlink(there, abs, kind).then(() => true, () => false))) removed.push(relative(rootReal, abs))
      } else if (entry.isDirectory()) {
        stack.push(abs)
      }
    }
  }
  return removed
}

async function linkTarget(link: string): Promise<string> {
  return realpath(link).catch(async () => {
    const written = await readlink(link)
    if (familyOf() === 'windows') return canonicalPath(resolve(dirname(link), written))
    return written.split(sep).reduce((at, part) => canonicalPath(join(at, part)), isAbsolute(written) ? sep : dirname(link))
  })
}

