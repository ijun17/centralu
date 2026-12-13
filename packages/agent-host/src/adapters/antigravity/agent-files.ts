import { spawn as spawnChild } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, createReadStream, createWriteStream, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, watch, type FSWatcher } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createInflateRaw } from 'node:zlib'
import { errorMessage, isNewerVersion } from '@cc/protocol'
import { asObj } from '../../kernel/json-value.js'
import { processStartTime } from '../../dev-services/instance-lock.js'
import { whichTool } from '../../env-path.js'
import { HOST_PLATFORM, pathsOf, type Platform } from '../../os.js'
import { readZipEntriesFrom, ZipError, zipEntryStart, type ZipEntry } from '../../kernel/zip.js'
import { isLookupId } from '../acp/profile.js'
import { InstallFailure } from './failure.js'
import { AGY_INSTALL_SPACE_BYTES, isAllowedAgyArchiveUrl, isValidAgyVersion, normalizeSha256, sanitizeAgyCommand, type AgyArchive, type AgyPlatformKey, type AgyRelease } from './release.js'
import { realOs } from '../../os/real.js'

export function agyPlatformKey(platform: Platform = HOST_PLATFORM, arch: string = process.arch): AgyPlatformKey | null {
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null
  if (!cpu) return null
  if (platform === 'darwin') return `darwin-${cpu}`
  if (platform === 'linux') return `linux-${cpu}`
  if (platform === 'win32') return `windows-${cpu}`
  return null
}

export async function usagePlace(home: AgyHome): Promise<{ cwd: string; kept: string | null; keep(sessionId: string): Promise<void> }> {
  const cwd = resolve(join(home.root, 'usage'))
  await mkdir(cwd, { recursive: true })
  const file = join(home.root, 'usage-session.json')
  const kept = await readFile(file, 'utf8')
    .then((text) => asObj(JSON.parse(text)).sessionId)
    .catch(() => null)
  return { cwd, kept: typeof kept === 'string' && kept !== '' ? kept : null, keep: (sessionId) => writeFile(file, `${JSON.stringify({ sessionId })}\n`) }
}

const AGY_MODELS_CACHE = 'models.json'

export async function readCachedAgyModels(home: AgyHome): Promise<string | null> {
  return readFile(join(home.root, AGY_MODELS_CACHE), 'utf8').catch(() => null)
}

export async function writeCachedAgyModels(home: AgyHome, text: string): Promise<void> {
  await writeFile(join(home.root, AGY_MODELS_CACHE), text, 'utf8')
}

export type AgyHome = {
  root: string
  versionDir: string
  geminiHome: string
}

export function agyHome(dataDir: string, version: string): AgyHome {
  const root = join(dataDir, 'tools', 'antigravity')
  return { root, versionDir: join(root, version), geminiHome: join(root, 'gemini-home') }
}

export function agyHomeWithVersion(home: AgyHome, version: string): AgyHome {
  if (!isValidAgyVersion(version)) throw new Error(`Invalid Antigravity version: ${version}`)
  return { root: home.root, versionDir: join(home.root, version), geminiHome: home.geminiHome }
}

export function agyProgram(home: AgyHome, archive: AgyArchive): string {
  return join(home.versionDir, archive.command)
}

export const INSTALL_MARKER = 'install.json'

export function isInstalled(home: AgyHome, archive: AgyArchive): boolean {
  try {
    const marker = asObj(JSON.parse(readFileSync(join(home.versionDir, INSTALL_MARKER), 'utf8')))
    if (marker.sha256 !== archive.sha256) return false
    return archive.files.every((f) => existsSync(join(home.versionDir, f)))
  } catch {
    return false
  }
}

function readInstalledArchive(home: AgyHome): AgyArchive | null {
  try {
    const marker = asObj(JSON.parse(readFileSync(join(home.versionDir, INSTALL_MARKER), 'utf8')))
    if (typeof marker.url !== 'string' || !isAllowedAgyArchiveUrl(marker.url)) return null
    if (typeof marker.sha256 !== 'string') return null
    const sha256 = normalizeSha256(marker.sha256)
    if (!sha256) return null
    if (typeof marker.command !== 'string') return null
    const command = sanitizeAgyCommand(marker.command)
    if (!command) return null
    if (!Array.isArray(marker.args) || !marker.args.every((a): a is string => typeof a === 'string')) return null
    if (!Array.isArray(marker.files) || marker.files.length === 0) return null
    const files: string[] = []
    for (const f of marker.files) {
      if (typeof f !== 'string') return null
      const clean = sanitizeAgyCommand(f)
      if (!clean || clean !== f) return null
      files.push(clean)
    }
    if (!files.includes(command)) return null
    if (!files.every((f) => existsSync(join(home.versionDir, f)))) return null
    return { url: marker.url, sha256, command, args: marker.args, files }
  } catch {
    return null
  }
}

export function findInstalledAgyVersions(rootDir: string): string[] {
  try {
    const entries = readdirSync(rootDir, { withFileTypes: true })
    const versions: string[] = []
    for (const ent of entries) {
      if (!ent.isDirectory() || !isValidAgyVersion(ent.name)) continue
      const markerPath = join(rootDir, ent.name, INSTALL_MARKER)
      if (existsSync(markerPath)) {
        versions.push(ent.name)
      }
    }
    return versions.sort((a, b) => (isNewerVersion(a, b) ? -1 : isNewerVersion(b, a) ? 1 : 0))
  } catch {
    return []
  }
}

export function findInstalledAgy(
  baseHome: AgyHome,
  knownReleases: Readonly<Record<string, AgyRelease>>,
  platformKey: AgyPlatformKey | null,
): { version: string; home: AgyHome; archive: AgyArchive } | null {
  for (const version of findInstalledAgyVersions(baseHome.root)) {
    const home = agyHomeWithVersion(baseHome, version)
    const fromMarker = readInstalledArchive(home)
    if (fromMarker) return { version, home, archive: fromMarker }
    const known = platformKey ? knownReleases[version]?.archives[platformKey] ?? null : null
    if (known && isInstalled(home, known)) return { version, home, archive: known }
  }
  return null
}

export function hasSignIn(home: AgyHome): boolean {
  const dir = join(home.geminiHome, 'antigravity-acp')
  try {
    const settings = asObj(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')))
    const auth = asObj(settings.auth)
    return typeof auth.type === 'string' && auth.type.length > 0
  } catch {
    return false
  }
}

type Env = Record<string, string | undefined>

export function agyAppPaths(platform: Platform, env: Env, home: string): string[] {
  const p = pathsOf(platform)
  const agy = p.join(home, '.local', 'bin', 'agy')
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? p.join(home, 'AppData', 'Local')
    const programs = env.ProgramFiles ?? 'C:\\Program Files'
    return [p.join(local, 'Programs', 'Antigravity'), p.join(local, 'Programs', 'Antigravity IDE'), p.join(programs, 'Google', 'Antigravity'), p.join(local, 'agy', 'bin', 'agy.exe')]
  }
  if (platform === 'darwin') return ['/Applications/Antigravity.app', p.join(home, 'Applications', 'Antigravity.app'), agy]
  return ['/usr/share/antigravity', '/opt/antigravity', '/opt/antigravity-ide', '/usr/bin/antigravity', '/usr/local/bin/antigravity', agy]
}

export function agyAppFinder(platform: Platform = HOST_PLATFORM, env: Env = process.env, home: string = homedir(), exists?: (path: string) => boolean): () => boolean {
  const paths = agyAppPaths(platform, env, home)
  return () => paths.some((p) => (exists ?? existsSync)(p)) || ['agy', 'antigravity'].some((name) => whichTool(name, env, platform, exists) !== null)
}

type DownloadBody = { total: number | null; chunks: AsyncIterable<Uint8Array> }

export type InstallIo = {
  download(url: string, signal: AbortSignal): Promise<DownloadBody>
  freeBytes(dir: string): Promise<number | null>
}

export const realInstallIo: InstallIo = {
  async download(url, signal) {
    const res = await fetch(url, { signal, redirect: 'follow', headers: { 'accept-encoding': 'identity' } })
    if (!res.ok || !res.body) throw new InstallFailure('network', `The download answered ${res.status} ${res.statusText}`.trim())
    return { total: decodedLength(res.headers), chunks: chunksOf(res.body) }
  },
  freeBytes: (dir) => Promise.resolve(realOs().files.freeBytesSync(dir)),
}

export function decodedLength(headers: Headers): number | null {
  const encoding = headers.get('content-encoding')?.trim().toLowerCase()
  if (encoding && encoding !== 'identity') return null
  const length = Number(headers.get('content-length'))
  return Number.isFinite(length) && length > 0 ? length : null
}

async function* chunksOf(body: ReadableStream<Uint8Array>): AsyncIterable<Uint8Array> {
  const reader = body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      yield value
    }
  } finally {
    reader.releaseLock()
  }
}

export type Progress = { received: number; total: number | null }

const PROGRESS_STEP_BYTES = 1024 * 1024

export async function installAgy(
  home: AgyHome,
  archive: AgyArchive,
  version: string,
  opts: { io?: InstallIo; signal: AbortSignal; onProgress?: (p: Progress) => void; platform?: Platform; pruneOldVersions?: boolean },
): Promise<void> {
  const io = opts.io ?? realInstallIo
  const { signal } = opts
  if (isInstalled(home, archive)) return
  await mkdir(home.root, { recursive: true })
  await removeStale(home.root, '.install-')
  const free = await io.freeBytes(home.root)
  if (free !== null && free < AGY_INSTALL_SPACE_BYTES) {
    throw new InstallFailure('disk_space', `Antigravity needs about ${mb(AGY_INSTALL_SPACE_BYTES)} MB free to install; ${mb(free)} MB are free`)
  }
  const work = await mkdtemp(join(home.root, `.install-${ownerTag()}-`))
  try {
    const zip = join(work, 'archive.zip')
    const sha = await download(io, archive.url, zip, signal, opts.onProgress)
    if (sha !== archive.sha256) throw new InstallFailure('checksum', `The downloaded archive does not match the version Centralu pins (sha256 ${sha.slice(0, 12)}…)`)
    cancelled(signal)
    const pkg = join(work, 'pkg')
    await unpack(zip, archive, pkg, signal, opts.platform ?? HOST_PLATFORM)
    await realOs().files.promises.rm(zip, { force: true })
    await writeFile(
      join(pkg, INSTALL_MARKER),
      `${JSON.stringify({ version, sha256: archive.sha256, url: archive.url, command: archive.command, args: archive.args, files: archive.files })}\n`,
    )
    cancelled(signal)
    if (isInstalled(home, archive)) return
    await realOs().files.promises.rm(home.versionDir, { recursive: true, force: true })
    await realOs().files.promises.rename(pkg, home.versionDir)
  } catch (err) {
    throw asFailure(err, signal)
  } finally {
    await realOs().files.promises.rm(work, { recursive: true, force: true }).catch(() => {})
  }
  if (opts.pruneOldVersions !== false) await removeOtherVersions(home)
}

async function download(io: InstallIo, url: string, to: string, signal: AbortSignal, onProgress?: (p: Progress) => void): Promise<string> {
  const body = await io.download(url, signal)
  const hash = createHash('sha256')
  const out = createWriteStream(to, { mode: 0o600 })
  const failed = new Promise<never>((_, reject) => out.once('error', reject))
  failed.catch(() => {})
  let received = 0
  let said = 0
  try {
    for await (const chunk of body.chunks) {
      cancelled(signal)
      hash.update(chunk)
      received += chunk.byteLength
      if (!out.write(chunk)) await Promise.race([new Promise<void>((resolve) => out.once('drain', () => resolve())), failed])
      if (received - said >= PROGRESS_STEP_BYTES) {
        said = received
        onProgress?.({ received, total: body.total })
      }
    }
    await Promise.race([new Promise<void>((resolve) => out.end(resolve)), failed])
  } finally {
    out.destroy()
  }
  if (body.total !== null && received !== body.total) throw new InstallFailure('network', `The download ended after ${received} of ${body.total} bytes`)
  onProgress?.({ received, total: body.total ?? received })
  return hash.digest('hex')
}

async function unpack(zip: string, archive: AgyArchive, dir: string, signal: AbortSignal, platform: Platform): Promise<void> {
  const fd = openSync(zip, 'r')
  let entries: ZipEntry[]
  let starts: Map<ZipEntry, number>
  try {
    const size = fstatSync(fd).size
    const read = (pos: number, len: number) => {
      const buf = Buffer.alloc(len)
      const got = readSync(fd, buf, 0, len, pos)
      return buf.subarray(0, got)
    }
    entries = readZipEntriesFrom(size, read, archive.files.length + 4).filter((e) => !(e.kind === 'dir' && e.size === 0))
    starts = new Map(entries.map((e) => [e, zipEntryStart(size, read, e)]))
  } finally {
    closeSync(fd)
  }
  const names = entries.map((e) => e.name).sort()
  const want = [...archive.files].sort()
  if (names.length !== want.length || names.some((n, i) => n !== want[i])) {
    throw new InstallFailure('unpack', `The archive holds ${names.join(', ') || 'nothing'}, not the files the release names (${want.join(', ')})`)
  }
  await mkdir(dir, { recursive: true })
  for (const e of entries) {
    if (e.kind !== 'file' || !/^[\w.-]+$/.test(e.name)) throw new InstallFailure('unpack', `The archive's entry ${e.name} is not a plain file`)
    if (e.method !== 0 && e.method !== 8) throw new InstallFailure('unpack', `The archive's entry ${e.name} uses compression method ${e.method}`)
    cancelled(signal)
    const path = join(dir, e.name)
    await unpackEntry(zip, e, starts.get(e) ?? 0, path, signal)
    if (platform !== 'win32') await chmod(path, 0o755)
  }
}

async function unpackEntry(zip: string, e: ZipEntry, start: number, path: string, signal: AbortSignal): Promise<void> {
  const tooLarge = () => new InstallFailure('unpack', `${e.name} does not unpack to the ${e.size} bytes it declares`)
  let written = 0
  const counted = new Transform({
    transform(chunk: Buffer, _enc, done) {
      written += chunk.length
      done(written > e.size ? tooLarge() : null, chunk)
    },
  })
  const out = createWriteStream(path, { mode: 0o755 })
  const source = e.compressedSize > 0 ? createReadStream(zip, { start, end: start + e.compressedSize - 1 }) : null
  try {
    if (!source) {
      if (e.size > 0) throw tooLarge()
      await pipeline(async function* () {}, out, { signal })
    } else if (e.method === 8) await pipeline(source, createInflateRaw(), counted, out, { signal })
    else await pipeline(source, counted, out, { signal })
  } catch (err) {
    if (err instanceof InstallFailure || signal.aborted) throw err
    const code: unknown = err instanceof Error ? Reflect.get(err, 'code') : undefined
    if (code === 'ENOSPC' || code === 'EDQUOT') throw err
    throw new InstallFailure('unpack', `${e.name} could not be unpacked: ${errorMessage(err)}`)
  }
  if (written !== e.size) throw tooLarge()
}

function cancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new InstallFailure('cancelled', 'The install was cancelled')
}

function asFailure(err: unknown, signal: AbortSignal): InstallFailure {
  if (err instanceof InstallFailure) return err
  if (signal.aborted) return new InstallFailure('cancelled', 'The install was cancelled')
  const code: unknown = err instanceof Error ? Reflect.get(err, 'code') : undefined
  if (code === 'ENOSPC' || code === 'EDQUOT') return new InstallFailure('disk_space', 'The disk filled up while Antigravity was being installed')
  if (err instanceof ZipError) return new InstallFailure('unpack', err.message)
  if (err instanceof TypeError || code === 'ECONNRESET' || code === 'ENOTFOUND' || code === 'ETIMEDOUT' || code === 'EAI_AGAIN') {
    return new InstallFailure('network', `The download failed: ${errorMessage(err)}`)
  }
  return new InstallFailure('failed', errorMessage(err))
}

export async function removeLeftovers(home: AgyHome): Promise<void> {
  await removeStale(home.root, '.install-')
  await removeStale(home.root, '.sign-in-')
  if (existsSync(join(home.versionDir, INSTALL_MARKER))) await removeOtherVersions(home)
}

export async function removeStale(root: string, prefix: string, gone: (rest: string) => boolean = (rest) => ownerGone(rest)): Promise<void> {
  const names = await readdir(root).catch((): string[] => [])
  const own = `${prefix}${ownerTag()}-`
  const stale = names.filter((n) => n.startsWith(prefix) && !n.startsWith(own) && gone(n.slice(prefix.length)))
  await Promise.all(stale.map((n) => realOs().files.promises.rm(join(root, n), { recursive: true, force: true }).catch(() => {})))
}

let ownStart: string | undefined

export function ownerTag(pid: number = process.pid, startOf: (pid: number) => string | null = processStartTime): string {
  if (pid === process.pid && startOf === processStartTime) {
    ownStart ??= startKey(startOf(pid))
    return `${pid}-${ownStart}`
  }
  return `${pid}-${startKey(startOf(pid))}`
}

const startKey = (started: string | null) => (started ? createHash('sha256').update(started).digest('hex').slice(0, 8) : '0')

export function ownerGone(rest: string, deps: { alive?: (pid: number) => boolean; startOf?: (pid: number) => string | null } = {}): boolean {
  const [, pidText, key] = /^(\d+)-([0-9a-f]{8}|0)-/.exec(rest) ?? []
  if (pidText === undefined || key === undefined) return false
  const pid = Number(pidText)
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  if (!(deps.alive ?? processAlive)(pid)) return true
  if (key === '0') return false
  const now = (deps.startOf ?? processStartTime)(pid)
  return now !== null && startKey(now) !== key
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err instanceof Error ? Reflect.get(err, 'code') : undefined) === 'EPERM'
  }
}

async function removeOtherVersions(home: AgyHome): Promise<void> {
  const names = await readdir(home.root).catch((): string[] => [])
  for (const n of names) {
    if (!/^\d+\.\d+\.\d+/.test(n)) continue
    const dir = join(home.root, n)
    if (dir === home.versionDir) continue
    await realOs().files.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

const mb = (bytes: number) => Math.round(bytes / (1024 * 1024))

export type BrowserFolder = {
  browser: string
  why: string
  refusal: 'no_browser_helper' | 'temp_unusable' | null
  watch(found: (text: string) => void): void
  temp: string
  remove(): Promise<void>
}

export type HelperPlaces = {
  node?: string
  spare?: string
  tmp?: string
}

export function spareFolder(platform: Platform = HOST_PLATFORM, home: string = homedir()): string {
  const p = pathsOf(platform)
  const own = platform === 'win32' ? p.join(home, 'AppData', 'Local') : platform === 'darwin' ? p.join(home, 'Library', 'Caches') : p.join(home, '.cache')
  return p.join(own, 'centralu-antigravity')
}

export type FolderFact = { path: string; link: boolean; dir: boolean; uid: number; mode: number }

async function folderFacts(spare: string): Promise<{ folder: FolderFact; above: FolderFact[] }> {
  const fact = (path: string, s: { isSymbolicLink(): boolean; isDirectory(): boolean; uid: number; mode: number }): FolderFact => ({
    path,
    link: s.isSymbolicLink(),
    dir: s.isDirectory(),
    uid: s.uid,
    mode: s.mode,
  })
  const folder = fact(spare, await lstat(spare))
  const above: FolderFact[] = []
  for (let p = await realpath(dirname(spare)); ; p = dirname(p)) {
    above.push(fact(p, await stat(p)))
    if (dirname(p) === p) break
  }
  return { folder, above }
}

export function notOwnFolder(facts: { folder: FolderFact; above: readonly FolderFact[] }, uid: number): string {
  const { folder } = facts
  if (folder.link) return 'is a link'
  if (!folder.dir) return 'is not a folder'
  if (folder.uid !== uid) return 'belongs to another user'
  if ((folder.mode & 0o022) !== 0) return 'can be changed by other users'
  const open = facts.above.find((f) => (f.uid !== uid && f.uid !== 0) || ((f.mode & 0o022) !== 0 && (f.mode & 0o1000) === 0))
  return open ? `is inside ${open.path}, which other users can change` : ''
}

export async function browserFolder(home: AgyHome, platform: Platform = HOST_PLATFORM, places: HelperPlaces = {}, session?: string): Promise<BrowserFolder> {
  const node = places.node ?? process.execPath
  const sep = platform === 'win32' ? ';' : ':'
  const nodeBad = platform === 'win32' ? unusableIn(node, sep) : ''
  if (nodeBad) return noHelper(`the Node program Centralu runs on is at ${node}, and Antigravity cannot be given a path with ${nodeBad} in it. Install Centralu (or that Node) in a folder whose path has none.`)
  await mkdir(home.root, { recursive: true })
  await removeStale(home.root, '.sign-in-')
  let dir = resolve(await mkdtemp(join(home.root, `.sign-in-${ownerTag()}-`)))
  const dataBad = unusableIn(dir, sep)
  if (dataBad) {
    await realOs().files.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
    const spare = resolve(places.spare ?? spareFolder(platform))
    const data = `Centralu's data folder is at ${home.root}, and Antigravity cannot be given a path with ${dataBad} in it`
    const move = 'Move the data folder to a path without them.'
    const spareBad = unusableIn(join(spare, '.sign-in-x'), sep)
    if (spareBad) return noHelper(`${data}; nor ${spareBad} in ${spare}, the folder Centralu tries instead. ${move}`)
    try {
      await mkdir(spare, { recursive: true, mode: 0o700 })
      const uid = platform === 'win32' ? undefined : process.getuid?.()
      const notOwn = uid === undefined ? '' : notOwnFolder(await folderFacts(spare), uid)
      if (notOwn) return noHelper(`${data}, and ${spare}, the folder Centralu tries instead, ${notOwn}. ${move}`)
      await removeStale(spare, '.sign-in-')
      dir = resolve(await mkdtemp(join(spare, `.sign-in-${ownerTag()}-`)))
    } catch (err) {
      return noHelper(`${data}, and ${spare}, the folder Centralu tries instead, could not be written to${codeNote(err)}. ${move}`)
    }
  }
  const winTemp = platform !== 'win32' ? '' : session ? sessionTemp(home, session) : join(dir, 'tmp')
  if (winTemp.length > WINDOWS_TEMP_MAX) {
    await removeDir(dir)
    return noHelper(`Antigravity unpacks itself into ${winTemp}, and on Windows that path can have at most ${WINDOWS_TEMP_MAX} characters (it has ${winTemp.length}). Move Centralu's data folder to a shorter path.`, 'temp_unusable')
  }
  await chmod(dir, 0o700).catch(() => {})
  let browser: string
  if (platform === 'win32') {
    const script = join(dir, 'open-url.mjs')
    await writeFile(script, WINDOWS_HELPER)
    browser = windowsBrowserCommand(node, script)
  } else {
    const helper = join(dir, 'open-url')
    const part = `${shQuote(join(dir, 'part-'))}"$$"`
    await writeFile(helper, `#!/bin/sh\nprintf '%s\\n' "$1" > ${part} && mv ${part} ${shQuote(join(dir, 'url-'))}"$$"\nexit 0\n`, { mode: 0o700 })
    await chmod(helper, 0o700)
    browser = usableBrowser(helper, ':') ? helper : ''
  }
  if (browser === '') {
    await realOs().files.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
    return noHelper(`the helper's folder ${dir} has a path Antigravity cannot be given (it holds ${unusableIn(dir, sep)}).`)
  }
  if (winTemp) {
    try {
      await mkdir(winTemp, { recursive: true })
    } catch (err) {
      await removeDir(dir)
      return noHelper(`Antigravity unpacks itself into ${winTemp}, and Centralu could not make that folder${codeNote(err)}. Check that Centralu can write to its data folder.`, 'temp_unusable')
    }
  }
  const ownTemp = platform === 'win32' ? '' : await posixTemp(places.tmp ?? posixTempRoot())
  const temp = winTemp || ownTemp
  const mine = Symbol('latest')
  const latest = () => session !== undefined && latestOf.get(session) === mine
  if (session && winTemp) {
    latestOf.set(session, mine)
    await removeUnpacked(winTemp, await unpacked(winTemp))
  }
  let watcher: FSWatcher | null = null
  const taken = new Set<string>()
  return {
    browser,
    why: '',
    refusal: null,
    watch(found) {
      const look = () => {
        let names: string[]
        try {
          names = readdirSync(dir).filter((n) => n.startsWith('url-') && !taken.has(n))
        } catch {
          return
        }
        for (const name of names) {
          taken.add(name)
          const path = join(dir, name)
          void readFile(path, 'utf8').then(
            async (text) => {
              await realOs().files.promises.rm(path, { force: true }).catch(() => {})
              found(text.trim())
            },
            () => {},
          )
        }
      }
      try {
        watcher = watch(dir, () => look())
        watcher.on('error', () => {})
      } catch {
        watcher = null
      }
      look()
    },
    temp,
    async remove() {
      watcher?.close()
      const left = latest() ? await unpacked(winTemp).then((names) => (latest() ? names : [])) : []
      const unpack = () => (winTemp && session !== undefined && isLookupId(session) ? removeDir(winTemp) : removeUnpacked(winTemp, latest() ? left : []))
      const rm = async () => (await Promise.all([removeDir(dir), unpack(), ...(ownTemp ? [removeDir(ownTemp)] : [])])).every(Boolean)
      const done = () => {
        if (session !== undefined && latest()) latestOf.delete(session)
      }
      if (await rm()) done()
      else setTimeout(() => void rm().then(done), HELD_AGAIN_MS).unref()
    },
  }
}

const HELD_AGAIN_MS = 5_000

const POSIX_TEMP_PREFIX = 'cc-agy-'

const POSIX_TEMP_ROOT_MAX = 42

export function posixTempRoot(system: string = tmpdir()): string {
  return system.length <= POSIX_TEMP_ROOT_MAX ? system : '/tmp'
}

export type RootFact = { link: boolean; uid: number; mode: number }

const rootFact = async (path: string): Promise<RootFact> => {
  const s = await lstat(path)
  return { link: s.isSymbolicLink(), uid: s.uid, mode: s.mode }
}

export async function posixTemp(root: string, look: (path: string) => Promise<RootFact> = rootFact, uid: number | undefined = process.getuid?.()): Promise<string> {
  const fact = await look(root).catch(() => null)
  const unsafe = !fact ? 'cannot be read' : fact.link ? 'is a link' : uid !== undefined && fact.uid !== uid && (fact.mode & 0o1000) === 0 ? "is another user's folder that anyone may change" : null
  if (unsafe) return systemTemp(root, unsafe)
  await removeStale(root, POSIX_TEMP_PREFIX)
  return mkdtemp(join(root, `${POSIX_TEMP_PREFIX}${ownerTag()}-`)).catch((err: unknown) => systemTemp(root, `could not hold one${codeNote(err)}`))
}

function systemTemp(root: string, why: string): '' {
  console.error(`[Antigravity] a process keeps the system's TEMP: ${root}, where its own would go, ${why}`)
  return ''
}

const latestOf = new Map<string, symbol>()

export function sessionTemp(home: AgyHome, session: string): string {
  return join(home.root, 'tmp', session)
}

async function unpacked(temp: string): Promise<string[]> {
  const names = await readdir(temp).catch((): string[] => [])
  return names.filter((n) => n.startsWith('_MEI'))
}

async function removeUnpacked(temp: string, names: readonly string[]): Promise<boolean> {
  const gone = await Promise.all(names.map((n) => removeDir(join(temp, n))))
  return gone.every(Boolean)
}

const removeDir = (dir: string): Promise<boolean> => realOs().files.promises.rm(dir, { recursive: true, force: true }).then(() => true, () => false)

export async function sweepSessionTemps(home: AgyHome, kept: (session: string) => boolean): Promise<void> {
  const root = join(home.root, 'tmp')
  const names = await readdir(root).catch((): string[] => [])
  await Promise.all(names.filter((n) => !kept(n)).map((n) => removeDir(join(root, n))))
}

const WINDOWS_TEMP_MAX = 118

const WINDOWS_HELPER = `import { renameSync, writeFileSync } from 'node:fs'
try {
  const tag = \`\${process.pid}-\${Date.now()}\`
  const part = new URL(\`./part-\${tag}\`, import.meta.url)
  writeFileSync(part, \`\${process.argv[2] ?? ''}\n\`)
  renameSync(part, new URL(\`./url-\${tag}\`, import.meta.url))
} catch {}
process.exit(0)
`

export function windowsBrowserCommand(node: string, script: string): string {
  if (!usableBrowser(node, ';') || !usableBrowser(script, ';')) return ''
  return `${shQuote(node)} ${shQuote(script)} %s`
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

const usableBrowser = (path: string, listSep: string) => unusableIn(path, listSep) === ''

const unusableIn = (path: string, listSep: string): string =>
  [listSep, '%s']
    .filter((c) => path.includes(c))
    .map((c) => `"${c}"`)
    .join(' and ')

const noHelper = (why: string, refusal: NonNullable<BrowserFolder['refusal']> = 'no_browser_helper'): BrowserFolder => ({ browser: '', why, refusal, watch() {}, temp: '', async remove() {} })

const codeNote = (err: unknown) => {
  const code: unknown = err instanceof Error ? Reflect.get(err, 'code') : undefined
  return typeof code === 'string' ? ` (${code})` : ''
}

export function openInBrowser(url: string, platform: Platform = HOST_PLATFORM): void {
  const [command, args] = platform === 'darwin' ? ['open', [url]] : platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]]
  try {
    const child = spawnChild(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => {})
    child.unref()
  } catch {}
}
