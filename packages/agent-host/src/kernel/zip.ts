export class ZipError extends Error {
  readonly code = 'internal'
}

export type ZipEntry = {
  name: string
  kind: 'file' | 'dir' | 'link' | 'other'
  method: number
  compressedSize: number
  size: number
  offset: number
}

const EOCD = 0x06054b50
const CEN = 0x02014b50
const LOC = 0x04034b50
const EOCD_SEARCH = 22 + 0xffff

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
    if (name.includes('�')) throw new ZipError('An entry name is not UTF-8; re-create the archive with UTF-8 names')
    if (flags & 0x1) throw new ZipError(`Encrypted entries are not supported: ${name}`)
    if (compressedSize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) throw new ZipError('ZIP64 archives are not supported')
    const mode = unixMode(madeBy, external)
    out.push({ name, kind: kindOf(name, mode, external), method, compressedSize, size, offset })
    p = nameEnd + extraLen + commentLen
  }
  return out
}

function unixMode(madeBy: number, external: number): number {
  const host = madeBy >> 8
  return host === 3 || host === 19 ? external >>> 16 : 0
}

function kindOf(name: string, mode: number, external: number): ZipEntry['kind'] {
  const type = mode & 0o170000
  if (type === 0o120000) return 'link'
  if (name.endsWith('/') || type === 0o040000 || (external & 0x10) !== 0) return 'dir'
  if (type !== 0 && type !== 0o100000) return 'other'
  return 'file'
}

export function zipEntryStart(size: number, read: (pos: number, len: number) => Buffer, e: ZipEntry): number {
  const head = e.offset + 30 <= size ? read(e.offset, 30) : null
  if (!head || head.length < 30 || head.readUInt32LE(0) !== LOC) throw new ZipError(`The zip file is damaged (bad local header): ${e.name}`)
  const start = e.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
  if (start + e.compressedSize > size) throw new ZipError(`The zip file is damaged (data out of range): ${e.name}`)
  return start
}
