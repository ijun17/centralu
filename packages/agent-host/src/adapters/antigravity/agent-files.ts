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

/**
 * The OS layer's part for Google's Antigravity agent (tooling/os-layer.js; docs/plans/antigravity-adapter.md §3, §4): a
 * program Centralu installs and runs from its own folder. Everything about it that touches the OS is here, so the rest of
 * the adapter (its setup, sign-in flow and ACP shape) knows no OS:
 *
 * - which of Google's builds this machine takes (`agyPlatformKey`)
 * - the folder layout under Centralu's data folder, and what is on disk there (`agyHome`, `isInstalled`, `hasSignIn`)
 * - the install: the download to disk, the unpack with each OS's file modes, the one rename that puts it in place
 * - the private folder of a process's `BROWSER` helper and TEMP (`browserFolder`), and the person's browser (`openInBrowser`)
 */

/** The registry's name for this machine's build, or null where Google ships none (a 32-bit or another OS) */
export function agyPlatformKey(platform: Platform = HOST_PLATFORM, arch: string = process.arch): AgyPlatformKey | null {
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null
  if (!cpu) return null
  if (platform === 'darwin') return `darwin-${cpu}`
  if (platform === 'linux') return `linux-${cpu}`
  if (platform === 'win32') return `windows-${cpu}`
  return null
}

/**
 * The Antigravity folder layout under `<data>/tools/antigravity/` (docs/plans/antigravity-adapter.md):
 * `<version>/`, `gemini-home/`, `.install-<owner>-<random>/`, `.sign-in-<owner>-<random>/` (browser helper and TEMP),
 * `tmp/<session>/` (session TEMP), `usage/` (`readAgyUsage` cwd), and `usage-session.json` (kept conversation).
 * `<owner>` names the host process that made the folder (`ownerTag`).
 */
/** Where the usage read runs (`usage/`), and the conversation it keeps for the next read (`usage-session.json`), if any */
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

/** Reads cached models JSON from Antigravity home if present */
export async function readCachedAgyModels(home: AgyHome): Promise<string | null> {
  return readFile(join(home.root, AGY_MODELS_CACHE), 'utf8').catch(() => null)
}

/** Persists models JSON to Antigravity home */
export async function writeCachedAgyModels(home: AgyHome, text: string): Promise<void> {
  await writeFile(join(home.root, AGY_MODELS_CACHE), text, 'utf8')
}

export type AgyHome = {
  root: string
  /** The installed version's folder */
  versionDir: string
  /** GEMINI_HOME: the `.gemini` folder itself, as the agent reads the variable */
  geminiHome: string
}

export function agyHome(dataDir: string, version: string): AgyHome {
  const root = join(dataDir, 'tools', 'antigravity')
  return { root, versionDir: join(root, version), geminiHome: join(root, 'gemini-home') }
}

/** Returns an AgyHome targeting a different version under the same root */
export function agyHomeWithVersion(home: AgyHome, version: string): AgyHome {
  if (!isValidAgyVersion(version)) throw new Error(`Invalid Antigravity version: ${version}`)
  return { root: home.root, versionDir: join(home.root, version), geminiHome: home.geminiHome }
}

/** The server's program in the installed folder */
export function agyProgram(home: AgyHome, archive: AgyArchive): string {
  return join(home.versionDir, archive.command)
}

/** The marker an install writes last, inside the folder it renames into place: present means the folder is whole */
export const INSTALL_MARKER = 'install.json'

/** Whether the pinned version is in place: its marker names the archive it came from, and every file is there */
export function isInstalled(home: AgyHome, archive: AgyArchive): boolean {
  try {
    const marker = asObj(JSON.parse(readFileSync(join(home.versionDir, INSTALL_MARKER), 'utf8')))
    if (marker.sha256 !== archive.sha256) return false
    return archive.files.every((f) => existsSync(join(home.versionDir, f)))
  } catch {
    return false
  }
}

/** Reads self-describing archive metadata from `install.json` and checks that all declared files exist on disk */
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

/**
 * Scans the Antigravity root folder for installed version directories (e.g. `1.4.3`, `1.5.2`)
 * that contain an `install.json` marker, returning versions sorted newest first.
 */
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

/**
 * Restores the newest valid Antigravity installation on disk (whether pinned or auto-updated).
 * Prefers self-describing metadata stored in `install.json`, falling back to `knownReleases` for legacy markers.
 */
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

/**
 * Whether the agent has a sign-in it will use without asking: `auth.type` in its settings, which `authenticate` writes and
 * every later process signs in from (spike §4). The token itself is not looked for: the agent keeps it in its own store
 * (1.4.3: the macOS Keychain when one is usable, otherwise a file in `GEMINI_HOME`; plan §4.2), which Centralu does not
 * read. A sign-in the settings still name but whose token is gone or no longer works is told at the next session, when the
 * agent asks for its own login (`SignInWanted`), and the line says sign-in required again (`AgySetup.noteSignedOut`)
 */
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

/**
 * Where the person's own Antigravity (the desktop app, or Google's `agy` command) lives on `platform`: a path check each,
 * no process started. Confirmed against Google's pages and users' reports; `*` marks a guess:
 * - macOS: `/Applications/Antigravity.app` (`~/Applications`*), `~/.local/bin/agy`
 * - Windows: `%LOCALAPPDATA%\Programs\Antigravity` (the per-user installer; `Antigravity IDE`*), `%ProgramFiles%\Google\Antigravity`,
 *   `%LOCALAPPDATA%\agy\bin\agy.exe`
 * - Linux: Google's apt package (`/usr/share/antigravity`, an `antigravity` launcher in `/usr/bin`) or a tarball unpacked
 *   anywhere; `/opt/antigravity`* and `/opt/antigravity-ide`* (community packages), `/usr/local/bin/antigravity`, `~/.local/bin/agy`
 * Both installers take a `--dir`, so the PATH is searched too (`agyAppFinder`).
 */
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

/**
 * Whether the person's own Antigravity is on this machine: one of `agyAppPaths`, or `agy` or `antigravity` on the PATH (the
 * host's own search, which starts nothing). Read at each setup read, so an app installed meanwhile shows at once.
 * `exists` stands in for the disk in tests.
 */
export function agyAppFinder(platform: Platform = HOST_PLATFORM, env: Env = process.env, home: string = homedir(), exists?: (path: string) => boolean): () => boolean {
  const paths = agyAppPaths(platform, env, home)
  return () => paths.some((p) => (exists ?? existsSync)(p)) || ['agy', 'antigravity'].some((name) => whichTool(name, env, platform, exists) !== null)
}

// ---------------------------------------------------------------------------------------------------------------------
// The install (plan §3.2), only when the person asks (`agents.installTool`; nothing is downloaded at startup):
//
// 1. room: the folder's free space is read first, so a full disk is said before 100 MB arrive
// 2. download: the pinned archive into a fresh `.install-<random>` folder beside the install, hashed as it arrives
// 3. check: its sha256 against the pinned one; a mismatch removes it, and nothing of it is unpacked
// 4. unpack: exactly the files the release names, as plain files with plain names (no folder, no link, no path), each to
//    its declared size, into a `pkg` folder there, marked runnable; the marker (`install.json`) written last
// 5. put in place: `pkg` renamed to `<version>/` in one step, so the folder the launcher reads is whole or absent
// 6. tidy: the temporary folder and any older version removed (best effort: a running session may hold its files)

type DownloadBody = { total: number | null; chunks: AsyncIterable<Uint8Array> }

/** What the install needs from the network and the disk's free space, apart for its tests */
export type InstallIo = {
  download(url: string, signal: AbortSignal): Promise<DownloadBody>
  /** Free bytes where `dir` is, or null when the OS cannot say */
  freeBytes(dir: string): Promise<number | null>
}

export const realInstallIo: InstallIo = {
  async download(url, signal) {
    // The archive as stored: `fetch` asks for gzip by itself, and Google's server then sends the zip gzipped with a
    // `content-length` of the gzipped size, which the decoded bytes never match (#1680, measured)
    const res = await fetch(url, { signal, redirect: 'follow', headers: { 'accept-encoding': 'identity' } })
    if (!res.ok || !res.body) throw new InstallFailure('network', `The download answered ${res.status} ${res.statusText}`.trim())
    return { total: decodedLength(res.headers), chunks: chunksOf(res.body) }
  },
  freeBytes: (dir) => Promise.resolve(realOs().files.freeBytesSync(dir)),
}

/**
 * The size of the body `fetch` hands back, when the headers say it: `content-length` counts the bytes on the wire, so it is
 * the decoded size only with no `content-encoding` (a server may encode even when asked for `identity`; the sha256 still
 * decides then)
 */
export function decodedLength(headers: Headers): number | null {
  const encoding = headers.get('content-encoding')?.trim().toLowerCase()
  if (encoding && encoding !== 'identity') return null
  const length = Number(headers.get('content-length'))
  return Number.isFinite(length) && length > 0 ? length : null
}

/** A fetch body's chunks, as they arrive */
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

/** Progress is said at most this often by bytes (the archive is ~110 MB: about a hundred steps) */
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
    // A folder there without a whole install (another version's sha, a damaged copy) is replaced; a whole one is kept
    if (isInstalled(home, archive)) return
    await realOs().files.promises.rm(home.versionDir, { recursive: true, force: true })
    // A scanner holding the program just written is waited for by the Os (os/held.ts)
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

/**
 * Exactly the release's files, plain names only, each to its declared size; anything else refuses the archive. Read from the
 * file as a stream, entry by entry: only the zip's directory is held in memory, never the 110 MB archive or a 280 MB entry
 */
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
    // Windows has no run bit: a program there is one by its name
    if (platform !== 'win32') await chmod(path, 0o755)
  }
}

/**
 * One entry, from the archive's file to its own: inflated as it is read, and stopped the moment it passes the size it declares
 * (a zip bomb), so it is refused before more than that is written
 */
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
  // An empty entry has no bytes to read (`createReadStream` reads to the end of the file when `end` is before `start`)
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

/**
 * What an earlier host left of an install or a sign-in it did not finish (it crashed, or was killed mid-way), plus older
 * version folders kept around by a background auto-update while the previous host was running: removed when this host
 * starts (`AgySetup`), before any install or sign-in of its own (plan §3.2)
 */
export async function removeLeftovers(home: AgyHome): Promise<void> {
  await removeStale(home.root, '.install-')
  await removeStale(home.root, '.sign-in-')
  if (existsSync(join(home.versionDir, INSTALL_MARKER))) await removeOtherVersions(home)
}

/**
 * The folders of that kind whose owner is provably gone. Another host may share this data folder's `tools/` and be in
 * the middle of its own: the keeper's next host starts while the last one drains, and a second host on the same data
 * folder with another `--db` takes its own lock, not this folder (#1680: a second host's start removed a
 * live sign-in). So a folder goes only when the process its name records has ended, or that pid now belongs to a process
 * that started at another time; a folder whose owner cannot be told is kept. This host's own are not judged: each judging
 * of a live owner runs `ps`
 */
export async function removeStale(root: string, prefix: string, gone: (rest: string) => boolean = (rest) => ownerGone(rest)): Promise<void> {
  const names = await readdir(root).catch((): string[] => [])
  const own = `${prefix}${ownerTag()}-`
  const stale = names.filter((n) => n.startsWith(prefix) && !n.startsWith(own) && gone(n.slice(prefix.length)))
  await Promise.all(stale.map((n) => realOs().files.promises.rm(join(root, n), { recursive: true, force: true }).catch(() => {})))
}

let ownStart: string | undefined

/**
 * This process, as a folder's name records its owner: `<pid>-<start>`, the start a short hash of when the process began
 * (`ps`), or `0` where that cannot be read (Windows). The pid alone could be another process's later
 */
export function ownerTag(pid: number = process.pid, startOf: (pid: number) => string | null = processStartTime): string {
  if (pid === process.pid && startOf === processStartTime) {
    ownStart ??= startKey(startOf(pid))
    return `${pid}-${ownStart}`
  }
  return `${pid}-${startKey(startOf(pid))}`
}

const startKey = (started: string | null) => (started ? createHash('sha256').update(started).digest('hex').slice(0, 8) : '0')

/**
 * Whether the process a folder's name records (after its prefix: `<pid>-<start>-<random>`) has provably ended: no
 * process has that pid, or the one that has it started at another time. A name without an owner, or an owner that may
 * still run (alive, its start unknown), is not gone
 */
export function ownerGone(rest: string, deps: { alive?: (pid: number) => boolean; startOf?: (pid: number) => string | null } = {}): boolean {
  const [, pidText, key] = /^(\d+)-([0-9a-f]{8}|0)-/.exec(rest) ?? []
  if (pidText === undefined || key === undefined) return false
  const pid = Number(pidText)
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  if (!(deps.alive ?? processAlive)(pid)) return true
  if (key === '0') return false
  // `ps` says the start in local time: hosts of one user running in different time zones may judge each other's folders stale
  const now = (deps.startOf ?? processStartTime)(pid)
  return now !== null && startKey(now) !== key
}

/** Whether a process has this pid (signal 0 tests without sending; EPERM means it exists, another user's) */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err instanceof Error ? Reflect.get(err, 'code') : undefined) === 'EPERM'
  }
}

/** Every version folder but the pinned one; `gemini-home` and the dot folders are never touched */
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

// ---------------------------------------------------------------------------------------------------------------------
// The browser helper's folder (plan §4)

export type BrowserFolder = {
  /**
   * What `BROWSER` is set to in the agent's process: a command its launcher (Python's `webbrowser`) runs with the address.
   * Empty where none can be written (every place for it has a path holding the list separator `BROWSER` is split at, or
   * `%s`): the agent's launcher would then start the browser itself, so a session and a sign-in refuse to start, saying
   * `why`
   */
  browser: string
  /** With no `browser`: which path holds which character, in plain words, for the refusal to show as it is. Else empty */
  why: string
  /** With no `browser`: the cause, as a refused session's `data.reason` says it. Else null */
  refusal: 'no_browser_helper' | 'temp_unusable' | null
  /**
   * Calls `found` with each address the helper hands over (a watch, and a look now for one written before the watch
   * began). Each is taken once: the file is removed as it is read, so a later process on the same folder is not told of it
   */
  watch(found: (text: string) => void): void
  /**
   * TMP, TEMP and TMPDIR, as the agent leaves what it puts there when killed. Windows: a session's own (`sessionTemp`), else
   * `tmp/` here; macOS and Linux: this folder's own (`posixTemp`), per handle (a session's restarts within one handle share
   * it), gone with it (#2467). Empty with no `browser`, or on macOS and Linux when none could be made (the system's then)
   */
  temp: string
  /** Ends the watch and removes the folder, and from a session's TEMP what the agent unpacked */
  remove(): Promise<void>
}

/** Where `browserFolder` may put the helper; each stands in for its real one in tests */
export type HelperPlaces = {
  /** The Node that runs the Windows helper (`process.execPath`) */
  node?: string
  /** The folder a helper's folder goes in when the data folder's path cannot be given to `BROWSER` (`spareFolder`) */
  spare?: string
  /** Where a macOS or Linux process's TEMP goes (`posixTempRoot`) */
  tmp?: string
}

/**
 * The person's own folder for a helper's folder when the data folder's path cannot be given to `BROWSER` (#1688): per
 * user by the OS's defaults and never emptied by age, as a temporary folder is (a cleaner removing a live helper would
 * send the agent's launcher on to the real browser), and never a folder other users share (`/tmp`, or a TEMP set to
 * `C:\Temp`, whose ACL a new file would inherit). Built from the home folder alone: `LOCALAPPDATA` and `XDG_CACHE_HOME`
 * may name a shared folder too. Its name is neither the Windows installer's folder (`%LOCALAPPDATA%\Centralu`) nor the
 * app's own (`app.centralu`), which an update or uninstall would touch
 */
export function spareFolder(platform: Platform = HOST_PLATFORM, home: string = homedir()): string {
  const p = pathsOf(platform)
  const own = platform === 'win32' ? p.join(home, 'AppData', 'Local') : platform === 'darwin' ? p.join(home, 'Library', 'Caches') : p.join(home, '.cache')
  return p.join(own, 'centralu-antigravity')
}

/** What `notOwnFolder` judges of one folder: `link` as `lstat` sees it, the rest as `stat` does */
export type FolderFact = { path: string; link: boolean; dir: boolean; uid: number; mode: number }

/** The spare folder itself (not followed if it is a link) and every folder above it, from its real parent up to the root */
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

/**
 * Why a POSIX spare folder is not the person's alone, or empty. The folder itself: a real folder, not a link, owned by
 * `uid`, that no group or other user can write. Every folder above it, resolved (so a `~/.cache` that is a link is
 * accepted where it leads somewhere only the person or root can change, and refused where it leads into another user's
 * folder): owned by `uid` or root, and writable by no one else unless sticky (as `/tmp` is: there no one renames
 * another's entry). Anyone who could write one of them could rename the person's folder and put their own in its place
 */
export function notOwnFolder(facts: { folder: FolderFact; above: readonly FolderFact[] }, uid: number): string {
  const { folder } = facts
  if (folder.link) return 'is a link'
  if (!folder.dir) return 'is not a folder'
  if (folder.uid !== uid) return 'belongs to another user'
  if ((folder.mode & 0o022) !== 0) return 'can be changed by other users'
  const open = facts.above.find((f) => (f.uid !== uid && f.uid !== 0) || ((f.mode & 0o022) !== 0 && (f.mode & 0o1000) === 0))
  return open ? `is inside ${open.path}, which other users can change` : ''
}

/**
 * A folder only this user can read (0700) beside the install, for one Antigravity process's browser: the `BROWSER` helper,
 * which writes the one argument it is given to a file of its own there (`url-<run>`) through a temporary name, so the
 * host never reads half an address. Every Antigravity process gets one (a sign-in, a session), so the agent never starts a
 * browser itself on any OS (#1685: on Windows that browser is the agent's child, inside the host's job object, and a Stop,
 * the sign-in's end or the host's exit ends it with every tab):
 * - **macOS and Linux**: a `sh` script, `BROWSER` its path (measured on macOS: the launcher runs it, and opens no browser)
 * - **Windows**: a batch file would hand the address to `cmd`, which splits it at `&`. So `BROWSER` is a command line,
 *   `'<node>' '<dir>/open-url.mjs' %s`: Python's launcher splits a `BROWSER` entry holding `%s` with `shlex` and runs it
 *   with no shell (CPython 3.14 `webbrowser.get`, the agent's runtime), so the address reaches the helper whole. The
 *   helper exits 0, so the launcher does not fall back to the default browser
 */
export async function browserFolder(home: AgyHome, platform: Platform = HOST_PLATFORM, places: HelperPlaces = {}, session?: string): Promise<BrowserFolder> {
  const node = places.node ?? process.execPath
  // A path holding the separator the launcher splits `BROWSER` at, or `%s`, cannot be in it (#1688): a data folder with one
  // falls back to `spareFolder`; that one too (or unwritable), or on Windows a Node path with one, leaves no helper. Each
  // path is judged as made and absolute (the agent runs in the session's folder, where a relative path names another file), and that string is the one used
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
      // Not the person's alone (POSIX): another user who can change it, or a folder above it, could put their own helper
      // in place of the person's, which the agent then runs as the person (#2012)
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
    // `url-<pid>`: each run its own name, so a rename never lands on a file the host is reading; exit 0 whatever happens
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
  // The session's latest process from here, so the only one to remove unpacks from its TEMP: the host may start the next
  // before an earlier handle's stop is over, and that end would otherwise take a live process's files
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
      // Still the latest once listed: no later process of the session had started, so every name is an ended one's
      const left = latest() ? await unpacked(winTemp).then((names) => (latest() ? names : [])) : []
      // A lookup's TEMP has no later process to keep it for: it goes whole
      const unpack = () => (winTemp && session !== undefined && isLookupId(session) ? removeDir(winTemp) : removeUnpacked(winTemp, latest() ? left : []))
      const rm = async () => (await Promise.all([removeDir(dir), unpack(), ...(ownTemp ? [removeDir(ownTemp)] : [])])).every(Boolean)
      const done = () => {
        if (session !== undefined && latest()) latestOf.delete(session)
      }
      // A killed agent's tree holds its files a moment past the stop, which does not wait for it (on Windows 0.9 to 1.9 s
      // after the kill, measured): tried once more then; what is still refused waits for a later start's sweep, or the
      // session's next start
      if (await rm()) done()
      else setTimeout(() => void rm().then(done), HELD_AGAIN_MS).unref()
    },
  }
}

const HELD_AGAIN_MS = 5_000

const POSIX_TEMP_PREFIX = 'cc-agy-'

/**
 * The longest system temporary folder a process's own goes in: under it, the folder's name (about 30 characters) and a
 * socket Python makes there (`pymp-…/listener-…`, about 31) stay within macOS's 104. macOS's own (about 49) is longer
 */
const POSIX_TEMP_ROOT_MAX = 42

/** Where a macOS or Linux process's own TEMP goes: the system's temporary folder, or `/tmp` when that one is too long */
export function posixTempRoot(system: string = tmpdir()): string {
  return system.length <= POSIX_TEMP_ROOT_MAX ? system : '/tmp'
}

/** What `posixTemp` judges of the folder it makes its own in, as `lstat` sees it */
export type RootFact = { link: boolean; uid: number; mode: number }

const rootFact = async (path: string): Promise<RootFact> => {
  const s = await lstat(path)
  return { link: s.isSymbolicLink(), uid: s.uid, mode: s.mode }
}

/**
 * A macOS or Linux process's own TEMP in `root`: private (0700), named for this host as the helper's folder is, so a later
 * host removes those of a host that ended without removing them. `root` is shared with other users, which is why the name
 * is never chosen ahead. Empty when it cannot be made, or when `root` is a link or another user's folder that is not sticky
 * (a `$TMPDIR` anyone may change, where another user could put their own folder in place of this one): the agent then
 * writes into the system's, as with no folder of its own, and host.log says why, as the session still starts
 */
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

/** Each session's latest process, by the folder `browserFolder` made for it */
const latestOf = new Map<string, symbol>()

/** A session's TEMP on Windows, the same for each of its processes, so what the agent keeps there outlasts a sleep */
export function sessionTemp(home: AgyHome, session: string): string {
  return join(home.root, 'tmp', session)
}

/** The folders 1.4.3 has unpacked itself into (`_MEI<id>`): all Centralu removes from a session's TEMP while it lives */
async function unpacked(temp: string): Promise<string[]> {
  const names = await readdir(temp).catch((): string[] => [])
  return names.filter((n) => n.startsWith('_MEI'))
}

/** Whether each of `names` in `temp` is gone */
async function removeUnpacked(temp: string, names: readonly string[]): Promise<boolean> {
  const gone = await Promise.all(names.map((n) => removeDir(join(temp, n))))
  return gone.every(Boolean)
}

const removeDir = (dir: string): Promise<boolean> => realOs().files.promises.rm(dir, { recursive: true, force: true }).then(() => true, () => false)

/** Removes every session's TEMP that `kept` does not keep: the session it was made for has been deleted for good */
export async function sweepSessionTemps(home: AgyHome, kept: (session: string) => boolean): Promise<void> {
  const root = join(home.root, 'tmp')
  const names = await readdir(root).catch((): string[] => [])
  await Promise.all(names.filter((n) => !kept(n)).map((n) => removeDir(join(root, n))))
}

/**
 * The longest `temp` 1.4.3's Windows build unpacks into, less 4 characters (measured, long paths off: 122 starts, 123 fails
 * with "Failed to create parent directory structure", which names no cause). Its deepest file is 137 characters below
 * `temp`, counting a `_MEI<id>` of 13, as each of the 8 seen was; the 4 are for an id that is longer
 */
const WINDOWS_TEMP_MAX = 118

/**
 * The Windows helper: the address to `url-<pid>-<time>` beside it, through a temporary name (each run its own, so the
 * rename never meets a file the host is reading), and exit 0 whatever happens: a non-zero exit would send the agent's
 * launcher on to the default browser, inside the job
 */
const WINDOWS_HELPER = `import { renameSync, writeFileSync } from 'node:fs'
try {
  const tag = \`\${process.pid}-\${Date.now()}\`
  const part = new URL(\`./part-\${tag}\`, import.meta.url)
  writeFileSync(part, \`\${process.argv[2] ?? ''}\n\`)
  renameSync(part, new URL(\`./url-\${tag}\`, import.meta.url))
} catch {}
process.exit(0)
`

/**
 * `BROWSER` for Windows: node and the helper, each in `shlex` single quotes (no escapes inside, so a backslash stays), and
 * `%s` where the launcher puts the address. Empty when a path holds `;` (the launcher splits `BROWSER` there) or `%s`
 */
export function windowsBrowserCommand(node: string, script: string): string {
  if (!usableBrowser(node, ';') || !usableBrowser(script, ';')) return ''
  return `${shQuote(node)} ${shQuote(script)} %s`
}

/** In single quotes, as both `sh` and `shlex` read them: nothing is escaped inside, and a `'` is closed, escaped and reopened */
const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

const usableBrowser = (path: string, listSep: string) => unusableIn(path, listSep) === ''

/**
 * What in `path` cannot be in `BROWSER`, in words (`";" and "%s"`), or empty: the separator its launcher splits it at, and
 * `%s` (where it puts the address)
 */
const unusableIn = (path: string, listSep: string): string =>
  [listSep, '%s']
    .filter((c) => path.includes(c))
    .map((c) => `"${c}"`)
    .join(' and ')

/** No folder, and why: nothing on disk to remove */
const noHelper = (why: string, refusal: NonNullable<BrowserFolder['refusal']> = 'no_browser_helper'): BrowserFolder => ({ browser: '', why, refusal, watch() {}, temp: '', async remove() {} })

/** A failed call's error code, as ` (EACCES)`, or empty */
const codeNote = (err: unknown) => {
  const code: unknown = err instanceof Error ? Reflect.get(err, 'code') : undefined
  return typeof code === 'string' ? ` (${code})` : ''
}

/** The person's browser on this machine, started apart from the host and never through a shell */
export function openInBrowser(url: string, platform: Platform = HOST_PLATFORM): void {
  const [command, args] = platform === 'darwin' ? ['open', [url]] : platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]]
  try {
    const child = spawnChild(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => {})
    child.unref()
  } catch {
    // Nothing to tell the person beyond the sign-in's own end: a browser that did not open times the sign-in out
  }
}
