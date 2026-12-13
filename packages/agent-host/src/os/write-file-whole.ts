import { randomBytes } from 'node:crypto'
import type { OsFiles } from './port.js'

const tempBeside = (path: string): string => `${path}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`

export function writeFileWhole(files: OsFiles, path: string, text: string, opts: { mode?: number } = {}): void {
  const tmp = tempBeside(path)
  try {
    files.writeFileSync(tmp, text, { mode: opts.mode, flag: 'wx' })
    files.renameSync(tmp, path)
  } finally {
    try {
      files.rmSync(tmp, { force: true })
    } catch {}
  }
}

export async function writeFileWholeAsync(files: OsFiles, path: string, text: string): Promise<void> {
  const tmp = tempBeside(path)
  try {
    await files.promises.writeFile(tmp, text, { flag: 'wx' })
    await files.promises.rename(tmp, path)
  } finally {
    await files.promises.rm(tmp, { force: true }).catch(() => {})
  }
}
