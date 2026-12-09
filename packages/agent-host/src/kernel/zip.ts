/**
 * Zip reading that validates an archive's directory, here and not a library, which would unpack what this rejects (zip-slip
 * names, symlink entries, encryption): stored (0) and deflate (8), no ZIP64 (PKWARE APPNOTE 6.3.x). It reads no path: the
 * caller unpacks each entry from `zipEntryStart` under the name it validated, so the validated string is the one used
 */

export class ZipError extends Error {
  readonly code = 'internal'
}

export type ZipEntry = {
  /** The entry name verbatim (UTF-8). A directory ends with `/` */
  name: string
  kind: 'file' | 'dir' | 'link' | 'other'
  method: number
  compressedSize: number
  /** The unpacked size the central directory declares: the caller stops unpacking past it */
  size: number
  offset: number
}

const EOCD = 0x06054b50
const CEN = 0x02014b50
const LOC = 0x04034b50
/** How far back from the end to search, including the comment — a comment is at most 65535 bytes */
const EOCD_SEARCH = 22 + 0xffff

/**
 * Reads the central directory of an archive too large to hold in memory (Antigravity's, ~110 MB): only the end of the file
 * and the directory are read, through `read(position, length)`; if the entry count exceeds `maxEntries`, rejects before reading further
 */
export function readZipEntriesFrom(size: number, read: (pos: number, len: number) => Buffer, maxEntries: number): ZipEntry[] {
  const tailStart = Math.max(0, size - EOCD_SEARCH)
  const tail = read(tailStart, size - tailStart)
  let at = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD) {
      at = i
      break
    }
  }
  if (at < 0) throw new ZipError('This is not a zip file (no end of central directory)')
  const end = tailStart + at
  const disk = tail.readUInt16LE(at + 4)
  const cdDisk = tail.readUInt16LE(at + 6)
  const total = tail.readUInt16LE(at + 10)
  const cdSize = tail.readUInt32LE(at + 12)
  const cdOffset = tail.readUInt32LE(at + 16)
  if (disk !== 0 || cdDisk !== 0) throw new ZipError('Split zip archives are not supported')
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipError('ZIP64 archives are not supported')
  if (total > maxEntries) throw new ZipError(`The archive has ${total} entries; at most ${maxEntries} are accepted`)
  if (cdOffset + cdSize > end) throw new ZipError('The zip file is damaged (central directory out of range)')

  // The directory up to the end record, read on its own; `p` counts from the directory's start
  const cd = read(cdOffset, end - cdOffset)
  const limit = cd.length
  const out: ZipEntry[] = []
  let p = 0
  for (let n = 0; n < total; n++) {
    if (p + 46 > limit || cd.readUInt32LE(p) !== CEN) throw new ZipError('The zip file is damaged (bad central directory entry)')
    const madeBy = cd.readUInt16LE(p + 4)
    const flags = cd.readUInt16LE(p + 8)
    const method = cd.readUInt16LE(p + 10)
    const compressedSize = cd.readUInt32LE(p + 20)
    const size = cd.readUInt32LE(p + 24)
    const nameLen = cd.readUInt16LE(p + 28)
    const extraLen = cd.readUInt16LE(p + 30)
    const commentLen = cd.readUInt16LE(p + 32)
    const external = cd.readUInt32LE(p + 38)
    const offset = cd.readUInt32LE(p + 42)
    const nameEnd = p + 46 + nameLen
    if (nameEnd > limit) throw new ZipError('The zip file is damaged (entry name out of range)')
    const name = cd.toString('utf8', p + 46, nameEnd)
    // A name that does not decode as UTF-8 (an old code page) is never guessed at — writing a file under a guessed name would
    // differ from the list the person saw
    if (name.includes('�')) throw new ZipError('An entry name is not UTF-8; re-create the archive with UTF-8 names')
    if (flags & 0x1) throw new ZipError(`Encrypted entries are not supported: ${name}`)
    if (compressedSize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) throw new ZipError('ZIP64 archives are not supported')
    const mode = unixMode(madeBy, external)
    out.push({ name, kind: kindOf(name, mode, external), method, compressedSize, size, offset })
    p = nameEnd + extraLen + commentLen
  }
  return out
}

/** For a bundle made on Unix (made-by host 3, macOS 19), the upper 16 bits of the external attributes are the mode */
function unixMode(madeBy: number, external: number): number {
  const host = madeBy >> 8
  return host === 3 || host === 19 ? external >>> 16 : 0
}

/**
 * An entry's kind. A symlink (`S_IFLNK`) is recognized only by its Unix mode; unpacked as a regular file it turns the path it
 * points at into a file, and unpacked as a real symlink it is the oldest zip-slip attack
 */
function kindOf(name: string, mode: number, external: number): ZipEntry['kind'] {
  const type = mode & 0o170000
  if (type === 0o120000) return 'link'
  if (name.endsWith('/') || type === 0o040000 || (external & 0x10) !== 0) return 'dir'
  if (type !== 0 && type !== 0o100000) return 'other'
  return 'file'
}

/**
 * Where an entry's stored bytes begin, read through its local header (`readZipEntriesFrom`'s `read`), checked to lie inside the file.
 * The sizes are the central directory's: a local header's are 0 with a data descriptor
 */
export function zipEntryStart(size: number, read: (pos: number, len: number) => Buffer, e: ZipEntry): number {
  const head = e.offset + 30 <= size ? read(e.offset, 30) : null
  if (!head || head.length < 30 || head.readUInt32LE(0) !== LOC) throw new ZipError(`The zip file is damaged (bad local header): ${e.name}`)
  const start = e.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
  if (start + e.compressedSize > size) throw new ZipError(`The zip file is damaged (data out of range): ${e.name}`)
  return start
}
