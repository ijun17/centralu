import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, chownSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync, lstatSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const TAURI_DIR = join(ROOT, 'apps/desktop/src-tauri')
export const SHELL_DIR = join(TAURI_DIR, 'shell')
export const LOCK_FILE = join(ROOT, 'packaging/shell/shell.lock')
export const APP_DIR_NAME = 'Centralu.app'
export const EXE_NAME = 'centralu-shell'
export const BUNDLE_ID = 'app.centralu.agent'
export const REPO = 'ijun17/centralu'
export const LOCK_FORMAT = 1
const FIXED_TIME = new Date('2001-01-01T00:00:00Z')

export interface LockEntry {
  version: number
  platform: string
  sha256: string
  cdhash: string
  url: string
}

export function shellVersionInSource(): number {
  const m = readFileSync(join(SHELL_DIR, 'src/lib.rs'), 'utf8').match(/^pub const SHELL_VERSION: u64 = (\d+);$/m)
  if (!m) throw new Error('SHELL_VERSION not found in shell/src/lib.rs')
  return Number(m[1])
}

export function plistShellVersion(plist = readFileSync(join(SHELL_DIR, 'Info.plist'), 'utf8')): number | undefined {
  const m = plist.match(/<key>CentraluShellVersion<\/key>\s*<integer>(\d+)<\/integer>/)
  return m ? Number(m[1]) : undefined
}

export const releaseTag = (version: number) => `shell-v${version}`
export const assetName = (version: number, platform: string) => `Centralu-shell-v${version}-${platform}.zip`
export const assetUrl = (version: number, platform: string) =>
  `https://github.com/${REPO}/releases/download/${releaseTag(version)}/${assetName(version, platform)}`
export const shellPlatform = () => `${process.platform}-${process.arch}`

export function readLock(file = LOCK_FILE): LockEntry[] {
  const json = JSON.parse(readFileSync(file, 'utf8')) as { format?: unknown; shells?: unknown }
  if (json.format !== LOCK_FORMAT) throw new Error(`${file}: format ${String(json.format)} is not ${LOCK_FORMAT}`)
  if (!Array.isArray(json.shells)) throw new Error(`${file}: "shells" is not a list`)
  const seen = new Set<string>()
  return json.shells.map((raw: unknown, i: number) => {
    const e = raw as Partial<LockEntry>
    const where = `${file}: shells[${i}]`
    if (!Number.isInteger(e.version) || (e.version as number) < 1) throw new Error(`${where}: version must be a positive integer`)
    if (typeof e.platform !== 'string' || !/^[a-z0-9]+-[a-z0-9]+$/.test(e.platform)) throw new Error(`${where}: platform`)
    if (typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256)) throw new Error(`${where}: sha256 must be 64 lowercase hex`)
    if (typeof e.cdhash !== 'string' || !/^[0-9a-f]{40}$/.test(e.cdhash)) throw new Error(`${where}: cdhash must be 40 lowercase hex`)
    const version = e.version as number
    if (e.url !== assetUrl(version, e.platform)) throw new Error(`${where}: url must be ${assetUrl(version, e.platform)}`)
    const key = `${version} ${e.platform}`
    if (seen.has(key)) throw new Error(`${where}: shell ${version} for ${e.platform} is listed twice`)
    seen.add(key)
    return { version, platform: e.platform, sha256: e.sha256, cdhash: e.cdhash, url: e.url }
  })
}

export function lockEntryFor(version: number, platform: string, entries = readLock()): LockEntry | undefined {
  return entries.find((e) => e.version === version && e.platform === platform)
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export function buildShellExe(opts: { targetDir: string; release: boolean; testKey?: string }): string {
  if (opts.testKey && opts.release) throw new Error('a test key goes only into a debug build of the shell')
  const env = { ...process.env }
  delete env.CENTRALU_SHELL_TEST_KEY
  if (opts.testKey) env.CENTRALU_SHELL_TEST_KEY = opts.testKey
  const args = ['build', '--manifest-path', join(TAURI_DIR, 'Cargo.toml'), '-p', 'centralu-shell', '--target-dir', opts.targetDir]
  if (opts.release) args.push('--release')
  if (opts.testKey) args.push('--features', 'test-key')
  execFileSync('cargo', args, { stdio: ['ignore', 'inherit', 'inherit'], env })
  const exe = join(opts.targetDir, opts.release ? 'release' : 'debug', EXE_NAME)
  if (!existsSync(exe)) throw new Error(`cargo did not produce ${exe}`)
  return exe
}

export function assembleBundle(exe: string, outDir: string): string {
  const app = join(outDir, APP_DIR_NAME)
  rmSync(app, { recursive: true, force: true })
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true })
  mkdirSync(join(app, 'Contents/Resources'), { recursive: true })
  copyFileSync(join(SHELL_DIR, 'Info.plist'), join(app, 'Contents/Info.plist'))
  copyFileSync(exe, join(app, 'Contents/MacOS', EXE_NAME))
  chmodSync(join(app, 'Contents/MacOS', EXE_NAME), 0o755)
  copyFileSync(join(TAURI_DIR, 'icons/icon.icns'), join(app, 'Contents/Resources/icon.icns'))
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', BUNDLE_ID, app], { stdio: ['ignore', 'ignore', 'inherit'] })
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--deep', app], { stdio: ['ignore', 'ignore', 'inherit'] })
  return app
}

function walk(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (lstatSync(p).isDirectory()) out.push(...walk(p))
    out.push(p)
  }
  return out
}

export function zipBundle(app: string, zip: string): void {
  const uid = process.getuid?.() ?? 0
  const gid = process.getgid?.() ?? 0
  for (const p of [...walk(app), app]) {
    chownSync(p, uid, gid)
    utimesSync(p, FIXED_TIME, FIXED_TIME)
  }
  rmSync(zip, { force: true })
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', '--norsrc', '--noextattr', '--noqtn', '--noacl', app, zip])
}

export function cdhashOf(app: string): string {
  const r = spawnSync('/usr/bin/codesign', ['-d', '-vvv', app], { encoding: 'utf8' })
  const cdhash = parseCdhash(`${r.stdout}\n${r.stderr}`)
  if (r.status !== 0 || !cdhash) throw new Error(`no CDHash in codesign's description of ${app}: ${r.stderr}`)
  return cdhash
}

export function parseCdhash(details: string): string | undefined {
  return details.match(/^CDHash=([0-9a-f]{40})$/m)?.[1]
}

export function build(opts: { out: string; release: boolean; targetDir: string }): LockEntry & { zip: string; app: string } {
  const version = shellVersionInSource()
  if (plistShellVersion() !== version) throw new Error(`Info.plist says shell ${plistShellVersion()}, src/lib.rs says ${version}`)
  mkdirSync(opts.out, { recursive: true })
  const exe = buildShellExe({ targetDir: opts.targetDir, release: opts.release })
  const app = assembleBundle(exe, opts.out)
  const platform = shellPlatform()
  const zip = join(opts.out, assetName(version, platform))
  zipBundle(app, zip)
  return { version, platform, sha256: sha256File(zip), cdhash: cdhashOf(app), url: assetUrl(version, platform), zip, app }
}

export async function fetchPinned(entry: LockEntry, dest: string): Promise<string> {
  const res = await fetch(entry.url)
  if (!res.ok) throw new Error(`could not download ${entry.url}: HTTP ${res.status}`)
  const bytes = Buffer.from(await res.arrayBuffer())
  const got = createHash('sha256').update(bytes).digest('hex')
  if (got !== entry.sha256) throw new Error(`${entry.url} has sha256 ${got}; shell.lock pins ${entry.sha256}`)
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, bytes)
  return dest
}

if (isMain(import.meta.url)) {
  const [command] = process.argv.slice(2)
  const flag = (name: string) => {
    const i = process.argv.indexOf(name)
    return i === -1 ? undefined : process.argv[i + 1]
  }
  if (command === 'build') {
    const out = flag('--out')
    if (!out) throw new Error('--out is required')
    const entry = build({
      out,
      release: !process.argv.includes('--debug'),
      targetDir: flag('--target-dir') ?? join(TAURI_DIR, 'target'),
    })
    const json = flag('--json')
    if (json) writeFileSync(json, `${JSON.stringify(entry, null, 2)}\n`)
    console.log(JSON.stringify(entry, null, 2))
  } else if (command === 'zip' && process.argv[3] && process.argv[4]) {
    zipBundle(process.argv[3], process.argv[4])
    console.log(sha256File(process.argv[4]))
  } else {
    console.error('usage: shell-bundle.mts build --out <dir> [--debug] [--target-dir <dir>] [--json <file>] | zip <app> <zip>')
    process.exit(2)
  }
}
