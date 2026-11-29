import { randomBytes } from 'node:crypto'
import { errnoCode } from './errors.js'
import type { OsFiles } from './port.js'

/** A temp name beside `path` that no other writer, in this process or another, picks */
const tempBeside = (path: string): string => `${path}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`

/**
 * Writes `text` as the whole of `path` through a temp file of its own beside it (`wx`, the mode set at creation), so a reader
 * sees the old file or the new one. The temp file never stays. A rename Windows refuses for a moment (a scanner holds a file) is
 * tried again by the `Os` (os/held.ts). With `create` the file is linked into place only while there is none; false: another file won.
 */
export function writeFileWhole(files: OsFiles, path: string, text: string, opts: { mode?: number; create?: boolean } = {}): boolean {
  const tmp = tempBeside(path)
  try {
    files.writeFileSync(tmp, text, { mode: opts.mode, flag: 'wx' })
    if (opts.create) {
      try {
        files.linkSync(tmp, path)
      } catch (e) {
        if (errnoCode(e) === 'EEXIST') return false
        throw e
      }
      return true
    }
    files.renameSync(tmp, path)
    return true
  } finally {
    try {
      files.rmSync(tmp, { force: true })
    } catch {
      // Held by a scanner: the write's own error is the one to say
    }
  }
}

/** `writeFileWhole` without its options, for a write that must not block the host: a held rename waits without holding the thread */
export async function writeFileWholeAsync(files: OsFiles, path: string, text: string): Promise<void> {
  const tmp = tempBeside(path)
  try {
    await files.promises.writeFile(tmp, text, { flag: 'wx' })
    await files.promises.rename(tmp, path)
  } finally {
    await files.promises.rm(tmp, { force: true }).catch(() => {})
  }
}
