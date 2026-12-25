import { createHash } from 'node:crypto'
import { imageMime } from '../dev-services/fs.js'
import type { Os, OsDirent, OsStats } from '../os/port.js'
import { decodeEntities } from './html-text.js'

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

const COMMENT_OR_TAG = /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(\/?[a-z][^\s/>]*)/gi

const ATTRIBUTE = /[\s/]*([^\s/>=][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\s"'>][^\s>]*)))?/dy

const TEXT_ENDS: Record<string, RegExp> = { script: /<\/script(?=[\s/>])|$/gi, style: /<\/style(?=[\s/>])|$/gi, textarea: /<\/textarea(?=[\s/>])|$/gi, title: /<\/title(?=[\s/>])|$/gi }

type Written = { value: string; from: number; to: number }

function* imageSources(html: string): Generator<Written> {
  const next = new RegExp(COMMENT_OR_TAG)
  for (let m = next.exec(html); m; m = next.exec(html)) {
    const tag = m[1]?.toLowerCase()
    if (!tag) continue
    const { end, src } = attributesFrom(html, next.lastIndex)
    next.lastIndex = endOfText(html, tag, end)
    if (tag === 'img' && src) yield src
  }
}

function endOfText(html: string, tag: string, from: number): number {
  const ends = Object.hasOwn(TEXT_ENDS, tag) ? TEXT_ENDS[tag] : undefined
  if (!ends) return from
  ends.lastIndex = from
  return ends.exec(html)?.index ?? html.length
}

function attributesFrom(html: string, start: number): { end: number; src: Written | null } {
  const attribute = new RegExp(ATTRIBUTE)
  attribute.lastIndex = start
  let end = start
  let src: Written | null = null
  for (let a = attribute.exec(html); a; a = attribute.exec(html)) {
    end = attribute.lastIndex
    if (src || a[1]?.toLowerCase() !== 'src') continue
    const [from, to] = a.indices?.[2] ?? a.indices?.[3] ?? a.indices?.[4] ?? [end, end]
    src = { value: html.slice(from, to), from, to }
  }
  return { end, src }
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
  const parts: string[] = []
  let done = 0
  const seen = new Map<ReportImage, string | null>()
  for (const { value, from, to } of imageSources(html)) {
    const image = namedImage(images, value)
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
    parts.push(html.slice(done, from), uri)
    done = to
  }
  return parts.join('') + html.slice(done)
}
