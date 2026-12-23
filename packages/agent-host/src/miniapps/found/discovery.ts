import { createHash } from 'node:crypto'
import { errorMessage, serverNameProblem, type MiniappIcon } from '@cc/protocol'
import { assertExistingPathSync, isMissingPathError } from '../../dev-services/path-guard.js'
import { MANIFEST_FILE, MANIFEST_FILES, MAX_ICON_BYTES, MAX_MANIFEST_BYTES, miniappIdRefusal, parseManifest, type MiniappManifest } from '../rules/manifest.js'
import { outsideMiniappCode } from './folder-walk.js'
import { judgeImage } from '../../dev-services/image-bytes.js'
import { asObj, tryParseJson } from '../../kernel/json-value.js'
import { shippedPath } from '../../os.js'
import { isMissing } from '../../os/errors.js'
import type { OsDirent } from '../../os/port.js'
import { realOs } from '../../os/real.js'

const {
  files,
  paths: { path: host },
} = realOs()

const PROJECT_MINIAPPS_REL = '.centralu/miniapps'
const OLD_PROJECT_MINIAPPS_REL = '.centralu/apps'
const LEFT_USER_MINIAPPS_REL = 'apps'

export const VERBATIM_DIR = 'runtime'

const REQUIRED = [MANIFEST_FILE, 'server.mjs', host.join(VERBATIM_DIR, 'centralu-app-runtime.mjs'), host.join(VERBATIM_DIR, 'mcp-app.js')]

export function miniappTemplateDir(): string {
  return shippedPath(
    [
      new URL('./app-template/', import.meta.url),
      new URL('../../../app-template/', import.meta.url),
    ],
    'mini app template not found (or its runtime is missing)',
    (d) => REQUIRED.every((f) => files.existsSync(host.join(d, f))),
  )
}

export type MiniappPlaces = { template: string }

export const miniappPlaces = (): MiniappPlaces => ({ template: miniappTemplateDir() })

export type ScannedMiniapp = {
  folder: string
  root?: true
  dir: string
  hash: string | null
  manifest: MiniappManifest | null
  icon?: MiniappIcon
  error: string | null
  warnings: string[]
}

export type ScanResult = {
  apps: ScannedMiniapp[]
  watch: string[]
}

function scanMiniapps(root: string, rel: string, ancestors: readonly string[]): ScanResult {
  let entries: OsDirent[]
  try {
    assertExistingPathSync(root, rel)
    entries = files.readdirSync(host.join(root, rel), { withFileTypes: true })
  } catch (e) {
    if (!isMissingPathError(e) && !isMissing(e)) {
      return { apps: [], watch: [] }
    }
    const deepest = [...ancestors].reverse().find((a) => files.existsSync(host.join(root, a)))
    return { apps: [], watch: deepest === undefined ? [] : [deepest] }
  }

  const apps: ScannedMiniapp[] = []
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    if (!e.isDirectory() && !e.isSymbolicLink()) continue
    const folderRel = `${rel}/${e.name}`
    const dir = host.join(root, rel, e.name)
    try {
      if (!assertExistingPathSync(root, folderRel).isDirectory()) continue
    } catch (err) {
      if (isMissingPathError(err)) continue
      apps.push(invalid(e.name, dir, 'the mini app folder is a link that points outside its root — Centralu does not follow it'))
      continue
    }
    apps.push(readMiniapp(root, folderRel, e.name, dir))
  }
  apps.sort((a, b) => a.folder.localeCompare(b.folder))
  return { apps, watch: [rel, ...apps.flatMap((a) => [`${rel}/${a.folder}`, ...subfoldersOf(root, `${rel}/${a.folder}`)])] }
}

const SUBFOLDERS_WATCHED = 8

function subfoldersOf(root: string, appRel: string): string[] {
  try {
    return files.readdirSync(host.join(root, appRel), { withFileTypes: true })
      .filter((d) => d.isDirectory() && !outsideMiniappCode(d.name))
      .map((d) => (appRel ? `${appRel}/${d.name}` : d.name))
      .sort()
      .slice(0, SUBFOLDERS_WATCHED)
  } catch {
    return []
  }
}

export const hasManifest = (dir: string): boolean => MANIFEST_FILES.some((file) => files.existsSync(host.join(dir, file)))

function readManifestFile(root: string, folderRel: string): { text: string; file: string } | { missing: true } | { error: string } {
  for (const file of MANIFEST_FILES) {
    const rel = folderRel ? `${folderRel}/${file}` : file
    try {
      if (!assertExistingPathSync(root, rel).isFile()) return { error: `${file} is not a file` }
      return { file, text: readCapped(host.join(root, rel), MAX_MANIFEST_BYTES).toString('utf8') }
    } catch (err) {
      if (!isMissingPathError(err) && !isMissing(err)) return { error: `could not read ${file}: ${errorMessage(err)}` }
    }
  }
  return { missing: true }
}

function readMiniapp(root: string, folderRel: string, folder: string, dir: string): ScannedMiniapp {
  const read = readManifestFile(root, folderRel)
  if ('missing' in read) return invalid(folder, dir, `there is no ${MANIFEST_FILE}`)
  if ('error' in read) return invalid(folder, dir, read.error)
  const { text } = read
  const hash = createHash('sha256').update(text).digest('hex')
  const parsed = parseManifest(text, read.file)
  if (!parsed.ok) return { folder, dir, hash, manifest: null, error: parsed.error, warnings: parsed.warnings }
  if (parsed.manifest.id !== folder) {
    return {
      folder, dir, hash, manifest: null, warnings: parsed.warnings,
      error: `the folder name (${folder}) and the manifest's id (${parsed.manifest.id}) differ — the folder name is the mini app's id`,
    }
  }
  return { folder, dir, manifest: parsed.manifest, error: null, ...withIcon(dir, hash, parsed) }
}

function withIcon(dir: string, hash: string, { manifest, warnings }: { manifest: MiniappManifest; warnings: string[] }): Pick<ScannedMiniapp, 'hash' | 'icon' | 'warnings'> {
  if (manifest.icon === undefined) return { hash, warnings }
  const read = readIcon(dir, manifest.icon)
  if ('problem' in read) return { hash: `${hash} ${read.problem}`, warnings: [...warnings, `icon: ${manifest.icon} is not shown — ${read.problem}`] }
  return { hash: `${hash} ${createHash('sha256').update(read.data).digest('hex')}`, icon: read, warnings }
}

function readIcon(dir: string, rel: string): MiniappIcon | { problem: string } {
  try {
    if (!assertExistingPathSync(dir, rel).isFile()) return { problem: 'it is not a file' }
    const bytes = readCapped(host.join(dir, rel), MAX_ICON_BYTES)
    const judged = judgeImage(bytes)
    if (!judged) return { problem: 'it is not a PNG, JPEG, GIF, WebP or BMP image' }
    return 'note' in judged ? { problem: judged.note } : { mime: judged.mime, data: bytes.toString('base64') }
  } catch (err) {
    return { problem: isMissingPathError(err) || isMissing(err) ? 'there is no such file' : errorMessage(err) }
  }
}

export const BROKEN_ROOT_MINIAPP_ID = 'centralu-root'

function scanRootMiniapp(root: string, taken: readonly string[]): ScannedMiniapp | null {
  const read = readManifestFile(root, '')
  if ('missing' in read) return null
  const rootApp = (id: string, rest: Omit<ScannedMiniapp, 'folder' | 'dir' | 'root'>): ScannedMiniapp => ({
    folder: id,
    dir: root,
    root: true,
    ...rest,
  })
  if ('error' in read) return rootApp(BROKEN_ROOT_MINIAPP_ID, { hash: null, manifest: null, error: read.error, warnings: [] })
  const hash = createHash('sha256').update(read.text).digest('hex')
  const parsed = parseManifest(read.text, read.file)
  if (!parsed.ok) {
    const id = rawId(read.text)
    return rootApp(id !== null && !taken.includes(id) ? id : BROKEN_ROOT_MINIAPP_ID, { hash, manifest: null, error: parsed.error, warnings: parsed.warnings })
  }
  const { id } = parsed.manifest
  if (taken.includes(id)) {
    return rootApp(BROKEN_ROOT_MINIAPP_ID, {
      hash,
      manifest: null,
      warnings: parsed.warnings,
      error: `this project already has a mini app "${id}" in its .centralu folder — give the manifest at the project's root another id`,
    })
  }
  return rootApp(id, { manifest: parsed.manifest, error: null, ...withIcon(root, hash, parsed) })
}

function rawId(text: string): string | null {
  const id = asObj(tryParseJson(text)).id
  return typeof id === 'string' && serverNameProblem(id) === null ? id : null
}

export function scanProject(root: string): ScanResult {
  const current = scanMiniapps(root, PROJECT_MINIAPPS_REL, ['', '.centralu'])
  const old = scanMiniapps(root, OLD_PROJECT_MINIAPPS_REL, ['', '.centralu'])
  const oldManifests = new Set(old.apps.filter((a) => hasManifest(a.dir)).map((a) => a.folder))
  const kept = current.apps.filter((a) => hasManifest(a.dir) || !oldManifests.has(a.folder))
  const taken = new Set(kept.map((a) => a.folder))
  const apps = [...kept, ...old.apps.filter((a) => !taken.has(a.folder))].sort((a, b) => a.folder.localeCompare(b.folder))
  const inner = { apps, watch: [...current.watch, ...old.watch] }
  const rootApp = scanRootMiniapp(root, inner.apps.map((a) => a.folder))
  if (!rootApp) return { apps: inner.apps, watch: [...new Set(['', ...inner.watch])] }
  return {
    apps: [...inner.apps, rootApp],
    watch: [...new Set(['', ...inner.watch, ...subfoldersOf(root, '')])],
  }
}

export type LeftUserMiniapp = { appId: string; dir: string; error: string | null }

export function leftUserMiniapps(dataRoot: string, reservedIds: readonly string[]): LeftUserMiniapp[] {
  return scanMiniapps(dataRoot, LEFT_USER_MINIAPPS_REL, []).apps.map(({ folder, dir, manifest, error }) => ({
    appId: folder,
    dir,
    error: error ?? (manifest && miniappIdRefusal(manifest.id, reservedIds)),
  }))
}

function invalid(folder: string, dir: string, error: string): ScannedMiniapp {
  return { folder, dir, hash: null, manifest: null, error, warnings: [] }
}

function readCapped(path: string, max: number): Buffer {
  const fd = files.openSync(path, 'r')
  try {
    const size = files.fstatSync(fd).size
    if (size > max) {
      throw new Error(`it is over ${max} bytes (${size} bytes)`)
    }
    const buf = Buffer.alloc(size)
    let off = 0
    while (off < size) {
      const n = files.readSync(fd, buf, off, size - off, off)
      if (n === 0) break
      off += n
    }
    return buf.subarray(0, off)
  } finally {
    files.closeSync(fd)
  }
}
