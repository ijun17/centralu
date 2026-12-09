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

/**
 * Scans the places apps live (M4 A-2, plan decision 1).
 *
 *   project app   <registered project root>/.centralu/apps/<id>/centralu.app.json
 *   root app      <registered project root>/centralu.app.json — the project is the app (#1141)
 *   user app      <host data folder>/apps/<id>/centralu.app.json
 *
 * It also names where the app template lives (`appTemplateDir`), which a session copies to make an app.
 *
 * This file **only reads** — it does not create folders or start processes. What actually gets
 * started is decided by the runtime, based on trust. So an app in an untrusted project is
 * discovered here the same as any other, and shows up in the list with its reason.
 */

const PROJECT_APPS_REL = '.centralu/apps'
export const USER_APPS_REL = 'apps'
/** The same location as path segments — the folder creator (`createApp`) passes the guard one segment at a time */
export const PROJECT_APPS_PARTS = ['.centralu', 'apps'] as const
export const USER_APPS_PARTS = ['apps'] as const

/**
 * The app template (`packages/agent-host/app-template/`), which a session copies to make an app: the app guide names its
 * folder. It has to be an app that follows the rules from the start, so an agent that edits it keeps that shape.
 */

/** A build artifact (`build-app-runtime.mjs`), copied byte for byte */
export const VERBATIM_DIR = 'runtime'

/** These files must exist for this to count as a template — a template missing the runtime produces an app where `node server.mjs` never starts */
const REQUIRED = [MANIFEST_FILE, 'server.mjs', join(VERBATIM_DIR, 'centralu-app-runtime.mjs'), join(VERBATIM_DIR, 'mcp-app.js')]

/** Where the template lives, inside the package or next to a bundle's build output (`shippedPath`; `scripts/bundle.mjs` copies it there) */
export function appTemplateDir(): string {
  // The bundled layout is checked first — a packaged app trusts only the template next to it (whatever exists three levels up)
  return shippedPath(
    [
      new URL('./app-template/', import.meta.url), // the bundled build layout (next to resources/host/main.mjs)
      new URL('../../../app-template/', import.meta.url), // the source tree (src/apps/external → packages/agent-host)
    ],
    'app template not found (or its runtime is missing)',
    (d) => REQUIRED.every((f) => existsSync(join(d, f))),
  )
}

/** The folders the app guide names: the template, and the person's own apps in this host's data folder */
export type AppPlaces = { template: string; userApps: string }

export const appPlaces = (): AppPlaces => ({ template: appTemplateDir(), userApps: join(dataRoot(), ...USER_APPS_PARTS) })

export type ScannedApp = {
  /**
   * The app's id within its scope. For an app in an apps folder, the folder name, which equals the manifest's id when
   * the manifest is valid (rule below); for a root app, the manifest's id (`scanRootApp`)
   */
  folder: string
  /** A root app (#1141): the manifest stands at the project's own root, so the project is the app */
  root?: true
  /** The absolute path that will become the app process's cwd — exactly the path that was checked */
  dir: string
  /** A hash of the raw manifest text, to detect changes (null if missing or unreadable) */
  hash: string | null
  manifest: AppManifest | null
  error: string | null
  warnings: string[]
}

export type ScanResult = {
  apps: ScannedApp[]
  /**
   * The directories to watch (paths relative to the root). If an app folder does not exist yet,
   * this watches **the deepest ancestor that does exist** — because `.centralu/apps` appearing
   * later also has to be noticed.
   */
  watch: string[]
}

/**
 * @param root   the project root or the host data folder
 * @param rel    the parent of the app folders (PROJECT_APPS_REL | USER_APPS_REL)
 * @param ancestors  the ancestors to watch instead when `rel` does not exist (shallowest first).
 *                   Empty on the user side — watching the data folder itself would wake up on
 *                   every write to store.db.
 */
export function scanApps(root: string, rel: string, ancestors: readonly string[]): ScanResult {
  let entries: Dirent[]
  try {
    assertExistingPathSync(root, rel)
    entries = readdirSync(join(root, rel), { withFileTypes: true })
  } catch (e) {
    if (!isMissingPathError(e) && !isFsMissing(e)) {
      // A link pointing outside the root, or similar — treated the same as no apps, but also not watched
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
    /*
     * Checked with the **same guard** as folder watching (DirWatchers). If a link pointing outside
     * the root were accepted here alone, the result would be a half-working app that gets
     * discovered but never re-read when it changes — because watching rejects that same link.
     * What gets discovered and what gets watched have to agree.
     */
    try {
      if (!assertExistingPathSync(root, folderRel).isDirectory()) continue
    } catch (err) {
      if (isMissingPathError(err)) continue // disappeared while being read
      apps.push(invalid(e.name, dir, 'the app folder is a link that points outside its root — Centralu does not follow it'))
      continue
    }
    apps.push(readApp(root, folderRel, e.name, dir))
  }
  apps.sort((a, b) => a.folder.localeCompare(b.folder))
  return { apps, watch: [rel, ...apps.flatMap((a) => [`${rel}/${a.folder}`, ...subfoldersOf(root, `${rel}/${a.folder}`)])] }
}

/** The cap on subfolders watched per app folder — watching shares a budget of 256 (`MAX_WATCHED_DIRS`) per project */
const SUBFOLDERS_WATCHED = 8

/**
 * The folders directly under an app folder (C-4) — where code lives, like `ui/`. Since watching is
 * not recursive (`DirWatchers`), without this an edit to `ui/index.html` in an editor would go
 * unnoticed. This looks only one level deep: a deeper change is caught by the fingerprint at the
 * end of the building session's turn (`fingerprint.ts`). Folders starting with a dot and
 * `node_modules` are not the app's code (`outsideAppCode`).
 */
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

/** The raw manifest text at `manifestRel` under `root` (through the path guard, size capped), or why it could not be read (`missing` when there is none): discovery's reader and the import's */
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
  // A folder with no manifest might be one still being created — state what is missing instead of hiding it
  if ('missing' in read) return invalid(folder, dir, `there is no ${MANIFEST_FILE}`)
  if ('error' in read) return invalid(folder, dir, read.error)
  const { text } = read
  const hash = createHash('sha256').update(text).digest('hex')
  const parsed = parseManifest(text)
  if (!parsed.ok) return { folder, dir, hash, manifest: null, error: parsed.error, warnings: parsed.warnings }
  /*
   * The folder name is the id. This lets the filesystem prevent two apps with the same id from
   * existing in the same place (folder names cannot collide), and lets a person tell which app is
   * which just by looking at the folder.
   */
  if (parsed.manifest.id !== folder) {
    return {
      folder, dir, hash, manifest: null, warnings: parsed.warnings,
      error: `the folder name (${folder}) and the manifest's id (${parsed.manifest.id}) differ — the folder name is the app's id`,
    }
  }
  return { folder, dir, hash, manifest: parsed.manifest, error: null, warnings: parsed.warnings }
}

/**
 * The id a root app whose manifest is invalid is listed under: no app can take it (`centralu` is reserved, #93), so a
 * broken root manifest never reads or writes a real app's data, secrets or grants
 */
export const BROKEN_ROOT_APP_ID = 'centralu-root'

/**
 * The manifest at a project's own root (#1141): the project is the app. Null when there is none — a plain project,
 * which is most of them.
 *
 * Unlike an app in an apps folder, the folder name is not the id: the folder is the person's project, named as they
 * like, and the manifest's `id` names the app. So the id is the manifest's. A manifest that does not pass is still
 * listed (a broken app is never hidden), under its `id` when that much reads, or `BROKEN_ROOT_APP_ID`.
 *
 * `taken` is the ids of the project's apps in `.centralu/apps/`: those are unchanged by #1141, so one with the same id
 * keeps it, and the root app is listed invalid with the reason.
 */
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

/** The `id` of a manifest that did not pass, when it is at least an id's shape — so the app keeps its key while it is mended */
function rawId(text: string): string | null {
  const id = asObj(tryParseJson(text)).id
  return typeof id === 'string' && serverNameProblem(id) === null ? id : null
}

/**
 * Everything a registered project holds (#1141): its apps folder, and the manifest at its root.
 *
 * The root is watched always, not only while `.centralu` is missing: that is where a manifest appears or goes. A root
 * app's own subfolders (`ui/`) are watched like an app folder's, so an edit there is reflected the same way.
 */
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

/** A manifest over the size cap is never read to the end (see the MAX_MANIFEST_BYTES comment) */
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
