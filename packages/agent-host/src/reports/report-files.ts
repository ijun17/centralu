import { isReportName, REPORT_FILE } from '@cc/protocol'
import { errnoCode } from '../os/errors.js'
import type { Os } from '../os/port.js'
import { decodeEntities } from './html-text.js'
import { modifiedWith, reportImages, throughNoLink, withImages, type ReportImages } from './report-images.js'

export const REPORT_MAX_BYTES = 20 * 1024 * 1024

const TITLE_SCAN_BYTES = 64 * 1024

const TITLE_MAX_CHARS = 200

export type ReportFile = { id: string; file: string; modifiedAt: number; size: number; images: ReportImages }

export function servableReport(os: Os, root: string, id: string): { refused: 'gone' | 'too_large' | null; report: ReportFile | null } {
  const report = reportFileOf(os, root, id)
  if (!report) return { refused: 'gone', report: null }
  return report.size > REPORT_MAX_BYTES ? { refused: 'too_large', report: null } : { refused: null, report }
}

export function reportPageUrl(port: number, secret: string, id: string, hostOrigin: string, capture: boolean, machine: string | null): string {
  const query = new URLSearchParams({ host: hostOrigin, ...(capture ? { capture: '1' } : {}), ...(machine === null ? {} : { machine }) })
  return `http://127.0.0.1:${port}/${secret}/reports/${encodeURIComponent(id)}/?${query}`
}

export function reportFileOf(os: Os, root: string, id: string): ReportFile | null {
  if (!isReportName(id)) return null
  const folder = os.paths.path.join(root, id)
  const dir = os.files.lstatSync(folder, { throwIfNoEntry: false })
  if (!dir?.isDirectory() || dir.isSymbolicLink()) return null
  const file = os.paths.path.join(folder, REPORT_FILE)
  const st = os.files.lstatSync(file, { throwIfNoEntry: false })
  if (!st?.isFile() || st.isSymbolicLink()) return null
  const images = reportImages(os, folder)
  return { id, file, modifiedAt: modifiedWith(images, st), size: st.size, images }
}

export function listReportFiles(os: Os, root: string): ReportFile[] | null {
  let names: string[]
  try {
    names = os.files.readdirSync(root)
  } catch (e) {
    return errnoCode(e) === 'ENOENT' ? [] : null
  }
  return names
    .map((id) => {
      try {
        return reportFileOf(os, root, id)
      } catch {
        return null
      }
    })
    .filter((r): r is ReportFile => r !== null)
    .sort((a, b) => b.modifiedAt - a.modifiedAt || a.id.localeCompare(b.id))
}

export async function readReport(os: Os, report: ReportFile): Promise<string | null> {
  const html = (await readRegular(os, report.file, REPORT_MAX_BYTES))?.toString('utf8')
  if (!html) return null
  return withImages(html, report.images, REPORT_MAX_BYTES, async (image, max) => {
    const bytes = await readRegular(os, image.file, max, image.stats)
    return throughNoLink(os, os.paths.path.dirname(report.file), image.file) ? bytes : null
  })
}

async function readRegular(os: Os, file: string, max: number, listed?: { dev: bigint; ino: bigint }): Promise<Buffer | null> {
  const { O_RDONLY, O_NONBLOCK, O_NOFOLLOW } = os.files.constants
  const handle = await os.files.promises.open(file, O_RDONLY | O_NONBLOCK | O_NOFOLLOW).catch(() => null)
  if (!handle) return null
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > max) return null
    if (listed && (info.dev !== listed.dev || info.ino !== listed.ino)) return null
    const buf = Buffer.allocUnsafe(info.size + 1)
    let total = 0
    while (total < buf.length) {
      const { bytesRead } = await handle.read(buf, total, buf.length - total, total)
      if (bytesRead === 0) break
      total += bytesRead
    }
    return total > max ? null : buf.subarray(0, total)
  } finally {
    await handle.close()
  }
}

function tagText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, TITLE_MAX_CHARS)
}

export function reportTitle(html: string, id: string): string {
  const head = html.slice(0, TITLE_SCAN_BYTES)
  for (const tag of [/<title[^>]*>([\s\S]*?)<\/title>/i, /<h1[^>]*>([\s\S]*?)<\/h1>/i]) {
    const found = tagText(tag.exec(head)?.[1] ?? '')
    if (found) return found
  }
  return id.slice('YYYY-MM-DD-'.length).replace(/-+/g, ' ').trim() || id
}

export function readTitleOf(os: Os, report: ReportFile): string {
  try {
    const fd = os.files.openSync(report.file, os.files.constants.O_RDONLY | os.files.constants.O_NONBLOCK | os.files.constants.O_NOFOLLOW)
    try {
      const buf = Buffer.allocUnsafe(TITLE_SCAN_BYTES)
      const n = os.files.readSync(fd, buf, 0, TITLE_SCAN_BYTES, 0)
      return reportTitle(buf.subarray(0, n).toString('utf8'), report.id)
    } finally {
      os.files.closeSync(fd)
    }
  } catch {
    return reportTitle('', report.id)
  }
}
