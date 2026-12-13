import { createHash } from 'node:crypto'
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import { serverNameProblem } from '@cc/protocol'
import { assertExistingPathSync, isMissingPathError } from '../../dev-services/path-guard.js'
import { MANIFEST_FILE, MAX_MANIFEST_BYTES, parseManifest, type AppManifest } from './manifest.js'
import { outsideAppCode } from './folder-walk.js'
import { asObj, tryParseJson } from '../../kernel/json-value.js'
import { dataRoot } from '../../data-dir.js'
import { shippedPath } from '../../os.js'

const PROJECT_APPS_REL = '.centralu/apps'
export const USER_APPS_REL = 'apps'
export const PROJECT_APPS_PARTS = ['.centralu', 'apps'] as const
export const USER_APPS_PARTS = ['apps'] as const

export const VERBATIM_DIR = 'runtime'

const REQUIRED = [MANIFEST_FILE, 'server.mjs', join(VERBATIM_DIR, 'centralu-app-runtime.mjs'), join(VERBATIM_DIR, 'mcp-app.js')]

export function appTemplateDir(): string {
  return shippedPath(
    [
      new URL('./app-template/', import.meta.url),
      new URL('../../../app-template/', import.meta.url),
    ],
    'app template not found (or its runtime is missing)',
    (d) => REQUIRED.every((f) => existsSync(join(d, f))),
  )
}

export type AppPlaces = { template: string; userApps: string }

export const appPlaces = (): AppPlaces => ({ template: appTemplateDir(), userApps: join(dataRoot(), ...USER_APPS_PARTS) })

export type ScannedApp = {
  folder: string
  root?: true
  dir: string
  hash: string | null
  manifest: AppManifest | null
  error: string | null
  warnings: string[]
}

export type ScanResult = {
  apps: ScannedApp[]
  watch: string[]
}

export function scanApps(root: string, rel: string, ancestors: readonly string[]): ScanResult {
  let entries: Dirent[]
  try {
    assertExistingPathSync(root, rel)
    entries = readdirSync(join(root, rel), { withFileTypes: true })
  } catch (e) {
    if (!isMissingPathError(e) && !isFsMissing(e)) {
      return { apps: [], watch: [] }
    }
    const deepest = [...ancestors].reverse().find((a) => existsSync(join(root, a)))
    return { apps: [], watch: deepest === undefined ? [] : [deepest] }
  }

  const apps: ScannedApp[] = []
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    if (!e.isDirectory() && !e.isSymbolicLink()) continue
    const folderRel = `${rel}/${e.name}`
    const dir = join(root, rel, e.name)
    try {
      if (!assertExistingPathSync(root, folderRel).isDirectory()) continue
    } catch (err) {
      if (isMissingPathError(err)) continue
      apps.push(invalid(e.name, dir, 'the app folder is a link that points outside its root — Centralu does not follow it'))
      continue
    }
    apps.push(readApp(root, folderRel, e.name, dir))
  }
  apps.sort((a, b) => a.folder.localeCompare(b.folder))
  return { apps, watch: [rel, ...apps.flatMap((a) => [`${rel}/${a.folder}`, ...subfoldersOf(root, `${rel}/${a.folder}`)])] }
}

const SUBFOLDERS_WATCHED = 8

function subfoldersOf(root: string, appRel: string): string[] {
  try {
    return readdirSync(join(root, appRel), { withFileTypes: true })
      .filter((d) => d.isDirectory() && !outsideAppCode(d.name))
      .map((d) => (appRel ? `${appRel}/${d.name}` : d.name))
      .sort()
      .slice(0, SUBFOLDERS_WATCHED)
  } catch {
    return []
  }
}

export function readManifestFile(root: string, manifestRel: string): { text: string } | { missing: true } | { error: string } {
  try {
    if (!assertExistingPathSync(root, manifestRel).isFile()) return { error: `${MANIFEST_FILE} is not a file` }
    return { text: readCapped(join(root, manifestRel)) }
  } catch (err) {
    if (isMissingPathError(err) || isFsMissing(err)) return { missing: true }
    return { error: `could not read ${MANIFEST_FILE}: ${(err as Error).message}` }
  }
}

function readApp(root: string, folderRel: string, folder: string, dir: string): ScannedApp {
  const read = readManifestFile(root, `${folderRel}/${MANIFEST_FILE}`)
  if ('missing' in read) return invalid(folder, dir, `there is no ${MANIFEST_FILE}`)
  if ('error' in read) return invalid(folder, dir, read.error)
  const { text } = read
  const hash = createHash('sha256').update(text).digest('hex')
  const parsed = parseManifest(text)
  if (!parsed.ok) return { folder, dir, hash, manifest: null, error: parsed.error, warnings: parsed.warnings }
  if (parsed.manifest.id !== folder) {
    return {
      folder, dir, hash, manifest: null, warnings: parsed.warnings,
      error: `the folder name (${folder}) and the manifest's id (${parsed.manifest.id}) differ — the folder name is the app's id`,
    }
  }
  return { folder, dir, hash, manifest: parsed.manifest, error: null, warnings: parsed.warnings }
}

export const BROKEN_ROOT_APP_ID = 'centralu-root'

function scanRootApp(root: string, taken: readonly string[]): ScannedApp | null {
  const read = readManifestFile(root, MANIFEST_FILE)
  if ('missing' in read) return null
  const rootApp = (id: string, rest: Omit<ScannedApp, 'folder' | 'dir' | 'root'>): ScannedApp => ({
    folder: id,
    dir: root,
    root: true,
    ...rest,
  })
  if ('error' in read) return rootApp(BROKEN_ROOT_APP_ID, { hash: null, manifest: null, error: read.error, warnings: [] })
  const hash = createHash('sha256').update(read.text).digest('hex')
  const parsed = parseManifest(read.text)
  if (!parsed.ok) {
    const id = rawId(read.text)
    return rootApp(id !== null && !taken.includes(id) ? id : BROKEN_ROOT_APP_ID, { hash, manifest: null, error: parsed.error, warnings: parsed.warnings })
  }
  const { id } = parsed.manifest
  if (taken.includes(id)) {
    return rootApp(BROKEN_ROOT_APP_ID, {
      hash,
      manifest: null,
      warnings: parsed.warnings,
      error: `this project already has an app "${id}" in ${PROJECT_APPS_REL}/ — give the manifest at the project's root another id`,
    })
  }
  return rootApp(id, { hash, manifest: parsed.manifest, error: null, warnings: parsed.warnings })
}

function rawId(text: string): string | null {
  const id = asObj(tryParseJson(text)).id
  return typeof id === 'string' && serverNameProblem(id) === null ? id : null
}

export function scanProject(root: string): ScanResult {
  const inner = scanApps(root, PROJECT_APPS_REL, ['', '.centralu'])
  const rootApp = scanRootApp(root, inner.apps.map((a) => a.folder))
  if (!rootApp) return { apps: inner.apps, watch: [...new Set(['', ...inner.watch])] }
  return {
    apps: [...inner.apps, rootApp],
    watch: [...new Set(['', ...inner.watch, ...subfoldersOf(root, '')])],
  }
}

function invalid(folder: string, dir: string, error: string): ScannedApp {
  return { folder, dir, hash: null, manifest: null, error, warnings: [] }
}

function readCapped(path: string): string {
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    if (size > MAX_MANIFEST_BYTES) {
      throw new Error(`it is over ${MAX_MANIFEST_BYTES} bytes (${size} bytes)`)
    }
    const buf = Buffer.alloc(size)
    let off = 0
    while (off < size) {
      const n = readSync(fd, buf, off, size - off, off)
      if (n === 0) break
      off += n
    }
    return buf.subarray(0, off).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

function isFsMissing(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}
