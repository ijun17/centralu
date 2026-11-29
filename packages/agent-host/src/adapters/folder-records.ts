import { z } from 'zod'
import type { Os } from '../os/port.js'

/*
 * What an agent tool keeps of a conversation by its folder, and how the folder move of the Assistant's rename moves it
 * (#2532, lifecycle/folder-move.ts, docs/plans/assistant-rename.md "The folder move"). Each adapter that keeps such
 * records answers `folderRecords`; the helpers here copy, check and write them the same way for every tool.
 */

/** One folder, old and new: a renamed data folder, or one session's folder inside it */
export type FolderPair = { from: string; to: string }

/**
 * What one tool's records need: every session folder inside the renamed data folders, and where any path goes (`moved`:
 * matched by name and by its real place; null for a path outside them)
 */
export type ToolMoveInput = { readonly folders: readonly FolderPair[]; readonly moved: (path: string) => string | null }

/** What the person is told in the Inbox; `key` keeps it from being told twice; `untilMoved`: taken back once the move finishes */
export type MoveNotice = { body: string; key: string; untilMoved?: true }

/** What an agent tool keeps of a conversation by its folder, and how it moves (`folder-records.ts` of each adapter) */
export interface ToolRecords {
  readonly name: string
  /**
   * The plan's lines for this tool, and why its records cannot move now (null when they can). `waitsAlone`: the rest moves
   * without them, and they move at a later start; otherwise nothing moves
   */
  readonly plan: (input: ToolMoveInput) => Promise<{ lines: string[]; blocked: string | null; waitsAlone?: boolean }>
  /** Moves them; run again after a crash at any point, it finds what is done */
  readonly run: (input: ToolMoveInput, notice: (n: MoveNotice) => void) => Promise<void>
}

/** Where a file goes while it is copied, beside its final name: a crash leaves it to be written over */
const MOVING = '.centralu-moving'

/** The files under `root`, relative to it; none when it is not there */
export function filesUnder(os: Os, root: string): string[] {
  if (!(os.files.statSync(root, { throwIfNoEntry: false })?.isDirectory() ?? false)) return []
  return os.files
    .readdirSync(root, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile())
    .map((e) => os.paths.path.relative(root, os.paths.path.join(e.parentPath, e.name)))
    .sort()
}

export function removeEmptyFolders(os: Os, root: string): void {
  if (!(os.files.statSync(root, { throwIfNoEntry: false })?.isDirectory() ?? false)) return
  for (const name of os.files.readdirSync(root)) {
    const p = os.paths.path.join(root, name)
    if (os.files.lstatSync(p).isDirectory()) removeEmptyFolders(os, p)
  }
  if (os.files.readdirSync(root).length === 0) os.files.rmdirSync(root)
}

/**
 * One file to its new place (docs/plans/assistant-rename.md "The folder move"). With a copy already there: the same bytes
 * leave the new one; one that the other starts with (a run appended to one copy) leaves the longer; any other difference
 * leaves both, and the person is told (`diverged`)
 */
export function moveFile(os: Os, from: string, to: string): 'moved' | 'same' | 'longer kept' | 'diverged' | 'gone' {
  if (!os.files.existsSync(from)) return 'gone'
  if (os.files.existsSync(to)) {
    const c = compareFiles(os, from, to)
    if (c === 'differ') return 'diverged'
    if (c === 'longer') copyChecked(os, from, to)
    os.files.unlinkSync(from)
    return c === 'same' ? 'same' : 'longer kept'
  }
  copyChecked(os, from, to)
  os.files.unlinkSync(from)
  return 'moved'
}

/** Copies under a name of its own, flushes it, checks it byte for byte, then gives it its name */
function copyChecked(os: Os, from: string, to: string): void {
  const dirname = (p: string) => os.paths.path.dirname(p)
  os.files.mkdirSync(dirname(to), { recursive: true })
  const tmp = to + MOVING
  os.files.copyFileSync(from, tmp)
  const fd = os.files.openSync(tmp, 'r+')
  try {
    os.files.fsyncSync(fd)
  } finally {
    os.files.closeSync(fd)
  }
  if (compareFiles(os, from, tmp) !== 'same') throw new Error(`the copy of ${from} does not match it`)
  os.files.renameSync(tmp, to)
  os.files.fsyncDirSync(dirname(to))
}

/** `same`; `longer`: `a` is `b` and more; `shorter`: `b` is `a` and more; `differ`. Read a block at a time */
function compareFiles(os: Os, a: string, b: string): 'same' | 'longer' | 'shorter' | 'differ' {
  const fa = os.files.openSync(a, 'r')
  const fb = os.files.openSync(b, 'r')
  try {
    const ba = new Uint8Array(1 << 16)
    const bb = new Uint8Array(1 << 16)
    for (let pos = 0; ; pos += ba.length) {
      const na = readFull(os, fa, ba, pos)
      const nb = readFull(os, fb, bb, pos)
      for (let i = 0; i < Math.min(na, nb); i++) if (ba[i] !== bb[i]) return 'differ'
      // A block short of full is the file's end
      if (na !== nb) return na > nb ? 'longer' : 'shorter'
      if (na < ba.length) return 'same'
    }
  } finally {
    os.files.closeSync(fa)
    os.files.closeSync(fb)
  }
}

/** Reads until `buf` is full or the file ends; how many bytes it holds */
function readFull(os: Os, fd: number, buf: Uint8Array, pos: number): number {
  let n = 0
  while (n < buf.length) {
    const got = os.files.readSync(fd, buf, n, buf.length - n, pos + n)
    if (got === 0) break
    n += got
  }
  return n
}

const JSON_OBJECT = z.record(z.string(), z.unknown())

/** A JSON file holding an object, or null for anything else */
export function readJsonObject(os: Os, file: string): Record<string, unknown> | null {
  try {
    const v = JSON_OBJECT.safeParse(JSON.parse(os.files.readFileSync(file, 'utf8')))
    return v.success ? v.data : null
  } catch {
    return null
  }
}


/** Writes beside the file, flushes, reads it back, then puts it in place */
export function writeChecked(os: Os, file: string, text: string): void {
  const tmp = file + MOVING
  const fd = os.files.openSync(tmp, 'w')
  try {
    os.files.writeSync(fd, text)
    os.files.fsyncSync(fd)
  } finally {
    os.files.closeSync(fd)
  }
  if (os.files.readFileSync(tmp, 'utf8') !== text) throw new Error(`${tmp} does not read back as written`)
  os.files.renameSync(tmp, file)
}

