import { isReportName, REPORT_FILE } from '@cc/protocol'
import { errnoCode } from '../os/errors.js'
import type { Os, OsFileHandle, OsStats } from '../os/port.js'
import { decodeEntities } from './html-text.js'
import { modifiedWith, reportImages, throughNoLink, withImages } from './report-images.js'

export const REPORT_MAX_BYTES = 20 * 1024 * 1024

const TITLE_SCAN_BYTES = 64 * 1024

const TITLE_MAX_CHARS = 200

export type ReportFile = { id: string; file: string; stats: OsStats }

export function servableReport(os: Os, root: string, id: string): { refused: 'gone' | 'too_large' | null; report: ReportFile | null } {
  const report = reportFileOf(os, root, id)
  if (!report) return { refused: 'gone', report: null }
  return report.stats.size > REPORT_MAX_BYTES ? { refused: 'too_large', report: null } : { refused: null, report }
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
  const stats = os.files.lstatSync(file, { throwIfNoEntry: false })
  return stats?.isFile() && !stats.isSymbolicLink() ? { id, file, stats } : null
}

export async function modifiedAtOf(os: Os, report: ReportFile): Promise<number> {
  return modifiedWith(await reportImages(os, os.paths.path.dirname(report.file)), report.stats)
}

export function reportNames(os: Os, root: string): string[] | null {
  try {
    return os.files.readdirSync(root).filter(isReportName)
  } catch (e) {
    return errnoCode(e) === 'ENOENT' ? [] : null
  }
}

export async function readReport(os: Os, report: ReportFile): Promise<string | null> {
  const html = (await readRegular(os, report.file, REPORT_MAX_BYTES))?.toString('utf8')
  if (!html) return null
  const folder = os.paths.path.dirname(report.file)
  return withImages(html, await reportImages(os, folder), REPORT_MAX_BYTES, async (image, max) => {
    const bytes = await readRegular(os, image.file, max, image.stats)
    return throughNoLink(os, folder, image.file) ? bytes : null
  })
}

function openNoLink(os: Os, file: string): Promise<OsFileHandle | null> {
  const { O_RDONLY, O_NONBLOCK, O_NOFOLLOW } = os.files.constants
  return os.files.promises.open(file, O_RDONLY | O_NONBLOCK | O_NOFOLLOW).catch(() => null)
}

async function readRegular(os: Os, file: string, max: number, listed?: { dev: bigint; ino: bigint }): Promise<Buffer | null> {
  const handle = await openNoLink(os, file)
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

export async function readTitleOf(os: Os, report: ReportFile): Promise<string> {
  const handle = await openNoLink(os, report.file)
  try {
    const buf = Buffer.allocUnsafe(TITLE_SCAN_BYTES)
    const read = await handle?.read(buf, 0, TITLE_SCAN_BYTES, 0)
    return reportTitle(buf.toString('utf8', 0, read?.bytesRead ?? 0), report.id)
  } catch {
    return reportTitle('', report.id)
  } finally {
    await handle?.close().catch(() => {})
  }
}
