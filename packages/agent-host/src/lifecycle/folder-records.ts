import type { Os } from '../os/port.js'

export type FolderPair = { from: string; to: string }

export type ToolMoveInput = { readonly folders: readonly FolderPair[]; readonly moved: (path: string) => string | null }

export type MoveNotice = { body: string; key: string; untilMoved?: true }

export interface ToolRecords {
  readonly name: string
  readonly plan: (input: ToolMoveInput) => Promise<{ lines: string[]; blocked: string | null; waitsAlone?: boolean }>
  readonly run: (input: ToolMoveInput, notice: (n: MoveNotice) => void) => Promise<void>
}

const MOVING = '.centralu-moving'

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
      if (na !== nb) return na > nb ? 'longer' : 'shorter'
      if (na < ba.length) return 'same'
    }
  } finally {
    os.files.closeSync(fa)
    os.files.closeSync(fb)
  }
}

function readFull(os: Os, fd: number, buf: Uint8Array, pos: number): number {
  let n = 0
  while (n < buf.length) {
    const got = os.files.readSync(fd, buf, n, buf.length - n, pos + n)
    if (got === 0) break
    n += got
  }
  return n
}

export function writeChecked(os: Os, file: string, text: string): void {
  const tmp = file + MOVING
  const fd = os.files.openSync(tmp, 'w')
  try {
    os.files.writeSync(fd, text)
    os.files.fsyncSync(fd)
  } finally {
    os.files.closeSync(fd)
  }
  if (os.files.readFileSync(tmp, 'utf8') !== text) {
    os.files.unlinkSync(tmp)
    throw new Error(`${tmp} does not read back as written`)
  }
  os.files.renameSync(tmp, file)
}

