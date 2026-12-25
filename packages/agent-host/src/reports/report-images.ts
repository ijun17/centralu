import { createHash } from 'node:crypto'
import { imageMime } from '../dev-services/fs.js'
import type { Os, OsDirent, OsStats } from '../os/port.js'
import { decodeEntities, spliced, tagsOf, type Written } from './html-text.js'

const MAX_LISTED = 2000

export type ReportImage = { file: string; mime: string; stats: OsStats }

type ReportImages = ReadonlyMap<string, ReportImage>

export async function reportImages(os: Os, folder: string): Promise<ReportImages> {
  const found = new Map<string, ReportImage>()
  const folders = [{ path: folder, prefix: '' }]
  let listed = 0
  for (const { path, prefix } of folders) {
    for (const entry of await entriesOf(os, path)) {
      const at = os.paths.path.join(path, entry.name)
      const image = entry.isFile() ? await imageAt(os, at) : null
      if (image) found.set(`${prefix}${entry.name}`.normalize('NFC'), image)
      if (entry.isDirectory()) folders.push({ path: at, prefix: `${prefix}${entry.name}/` })
      if ((image || entry.isDirectory()) && ++listed === MAX_LISTED) return found
    }
  }
  return found
}

function entriesOf(os: Os, folder: string): Promise<OsDirent[]> {
  return os.files.promises.readdir(folder, { withFileTypes: true }).catch(() => [])
}

async function imageAt(os: Os, file: string): Promise<ReportImage | null> {
  const mime = imageMime(file)
  if (!mime) return null
  const stats = await os.files.promises.lstat(file).catch(() => null)
  return stats?.isFile() ? { file, mime, stats } : null
}

const FRACTIONS_OF_A_MS = 4096

export function modifiedWith(images: ReportImages, html: OsStats): number {
  if (images.size === 0) return html.mtimeMs
  const hash = createHash('sha256')
  let latest = html.mtimeMs
  for (const [name, { mtimeMs, ctimeMs, size }] of [['', html] as const, ...[...images].map(([name, i]) => [name, i.stats] as const)]) {
    hash.update(JSON.stringify([name, mtimeMs, ctimeMs, size]))
    latest = Math.max(latest, mtimeMs)
  }
  return latest + (hash.digest().readUInt32BE(0) % FRACTIONS_OF_A_MS) / FRACTIONS_OF_A_MS
}

export function throughNoLink(os: Os, folder: string, file: string): boolean {
  const { path } = os.paths
  try {
    let at = path.dirname(file)
    while (at !== folder && os.files.lstatSync(at).isDirectory()) at = path.dirname(at)
    return at === folder && os.files.lstatSync(at).isDirectory()
  } catch {
    return false
  }
}

function namedImage(images: ReportImages, src: string): ReportImage | undefined {
  const path = decodeEntities(src).trim().replace(/[?#][\s\S]*$/, '').replace(/^(?:\.\/)+/, '')
  try {
    return images.get(decodeURIComponent(path).normalize('NFC'))
  } catch {
    return images.get(path.normalize('NFC'))
  }
}

export async function withImages(html: string, images: ReportImages, max: number, read: (image: ReportImage, max: number) => Promise<Buffer | null>): Promise<string> {
  if (images.size === 0) return html
  let left = max - Buffer.byteLength(html)
  const changes: Written[] = []
  const seen = new Map<ReportImage, string | null>()
  for (const { name, attributes } of tagsOf(html)) {
    const src = name === 'img' ? attributes.get('src') : undefined
    const image = src && namedImage(images, src.value)
    if (!image) continue
    let uri = seen.get(image)
    if (uri === undefined) {
      const head = `data:${image.mime};base64,`
      const bytes = await read(image, Math.floor((left - head.length) / 4) * 3)
      uri = bytes && `${head}${bytes.toString('base64')}`
      seen.set(image, uri)
    }
    if (uri === null || uri.length > left) continue
    left -= uri.length
    changes.push({ ...src, value: uri })
  }
  return spliced(html, changes)
}
