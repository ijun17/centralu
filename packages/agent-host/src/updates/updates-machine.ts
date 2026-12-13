import { createRequire } from 'node:module'
import { APP_SLUG, errorMessage, isNewerVersion, REGISTRY_UNREACHABLE } from '@cc/protocol'
import { HOST_PLATFORM, installedCopyPath, installedCopyVersionSource, npmMachine, type Platform } from '../os.js'
import { resolveCommand, type ToolLaunch } from '../tool-launch.js'
import { execText, execTextSync } from '../os/exec.js'
import { realOs } from '../os/real.js'

const { files } = realOs()
const join = (...parts: string[]) => realOs().paths.path.join(...parts)
const dirname = (path: string) => realOs().paths.path.dirname(path)

const REGISTRY_URL = `https://registry.npmjs.org/${APP_SLUG}/latest`

export type LatestResult = { ok: true; version: string } | { ok: false; reason: string }

const INSTALL_TIMEOUT_MS = 5 * 60 * 1000

export type UpdateMachine = {
  fetchLatest: (timeoutMs: number) => Promise<LatestResult>
  run: (file: string, args: string[]) => Promise<void>
  installedCopy: () => string | null
  installedCopyVersion: (copy: string) => string | null
  globalPackage: () => Promise<GlobalPackage | null>
}

export type GlobalPackage = { launcher: string; version: string | null; platform: { name: string; version: string | null } | null }

async function npmGlobalPackage(): Promise<GlobalPackage | null> {
  const cmd = commandFor('npm', ['root', '-g'])
  const out = await execText(cmd.file, cmd.args, { timeoutMs: 60_000 }).then((r) => r.stdout, () => '')
  const root = out.trim().split(/\r?\n/).at(-1)?.trim()
  if (!root) return null
  const launcher = join(root, APP_SLUG, 'bin', `${APP_SLUG}.mjs`)
  if (!files.existsSync(launcher)) return null
  const manifest = join(root, APP_SLUG, 'package.json')
  return { launcher, version: packageVersion(manifest), platform: platformPackage(launcher, manifest, npmMachine()) }
}

export function platformPackage(launcher: string, manifest: string, machine: string): { name: string; version: string | null } | null {
  const name = `@${APP_SLUG}/${machine}`
  if (!Object.hasOwn(optionalDependencies(manifest), name)) return null
  try {
    return { name, version: packageVersion(createRequire(launcher).resolve(`${name}/package.json`)) }
  } catch {
    return { name, version: null }
  }
}

function optionalDependencies(file: string): Record<string, unknown> {
  try {
    const pkg: unknown = JSON.parse(files.readFileSync(file, 'utf8'))
    const deps = typeof pkg === 'object' && pkg !== null && 'optionalDependencies' in pkg ? pkg.optionalDependencies : null
    return typeof deps === 'object' && deps !== null ? { ...deps } : {}
  } catch {
    return {}
  }
}

export function existingCopy(path: string, platform: Platform = HOST_PLATFORM): string | null {
  if (!files.existsSync(path)) return null
  const app = installedCopyVersionSource(path, platform)?.kind === 'menu-entry' ? menuEntryApp(path) : null
  return app !== null && !files.existsSync(app) ? null : path
}

const WELL_FORMED = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/

export function wellFormedAtLeast(version: string | null, than: string): boolean {
  return version !== null && WELL_FORMED.test(version) && !isNewerVersion(than, version)
}

export function readInstalledCopyVersion(copy: string, platform: Platform = HOST_PLATFORM): string | null {
  const source = installedCopyVersionSource(copy, platform)
  if (!source) return null
  try {
    if (source.kind === 'menu-entry') {
      const app = menuEntryApp(copy)
      return app ? packageVersion(join(dirname(app), 'package.json')) : null
    }
    const text =
      source.kind === 'plutil'
        ? execTextSync('/usr/bin/plutil', source.args, { timeoutMs: 5_000 }).stdout
        : files.readFileSync(join(copy, source.name), 'utf8')
    return text.trim() || null
  } catch {
    return null
  }
}

function menuEntryApp(entry: string): string | null {
  try {
    return /^Exec="([^"]+)"/m.exec(files.readFileSync(entry, 'utf8'))?.[1] ?? null
  } catch {
    return null
  }
}

function packageVersion(file: string): string | null {
  try {
    const pkg: unknown = JSON.parse(files.readFileSync(file, 'utf8'))
    const version = typeof pkg === 'object' && pkg !== null && 'version' in pkg ? pkg.version : null
    return typeof version === 'string' && version.trim() ? version.trim() : null
  } catch {
    return null
  }
}

async function fetchLatestFromRegistry(timeoutMs: number): Promise<LatestResult> {
  try {
    const res = await fetch(REGISTRY_URL, { signal: AbortSignal.timeout(timeoutMs) })
    if (res.status === 404) return { ok: false, reason: `${APP_SLUG} is not on the registry` }
    if (!res.ok) return { ok: false, reason: `The registry answered ${res.status}` }
    const body: unknown = await res.json()
    const version = typeof body === 'object' && body !== null && 'version' in body ? body.version : undefined
    return typeof version === 'string'
      ? { ok: true, version }
      : { ok: false, reason: 'The registry answered in an unexpected shape' }
  } catch {
    return { ok: false, reason: REGISTRY_UNREACHABLE }
  }
}

export function commandFor(
  file: string,
  args: string[],
  resolve: (file: string) => ToolLaunch = (f) => resolveCommand(f),
): { file: string; args: string[] } {
  const launch = resolve(file)
  return { file: launch.command, args: [...launch.args, ...args] }
}

const NPM_404_NOTE = /^npm (?:error|ERR!) 404(?:\s+Note that you can also install from a|\s+tarball, folder, http url, or git (?:url|repo)\.)?$/i

export function failureDetail(file: string, stderr: string): string | null {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/complete log of this run/i.test(l) && !NPM_404_NOTE.test(l))
  return (file === 'npm' ? lines.at(-1) : lines[0]) ?? null
}

export function stderrOf(e: unknown): string {
  return e instanceof Error && 'stderr' in e && typeof e.stderr === 'string' ? e.stderr : ''
}

export function failureLine(e: unknown): string {
  const stderr = stderrOf(e)
  const code = e instanceof Error && 'exitCode' in e && (typeof e.exitCode === 'number' || typeof e.exitCode === 'string') ? `exit ${e.exitCode}: ` : ''
  const line = stderr.split(/\r?\n/).map((l) => l.trim()).find((l) => /\berr(?:or)?\b|ERR!/i.test(l) && !/complete log of this run/i.test(l))
  return `${code}${line ?? errorMessage(e)}`
}

export function runCommand(file: string, args: string[], resolve?: (file: string) => ToolLaunch): Promise<void> {
  const cmd = commandFor(file, args, resolve)
  return execText(cmd.file, cmd.args, { timeoutMs: INSTALL_TIMEOUT_MS }).then(
    () => undefined,
    (err: Error & { code?: unknown; stderr?: string }) => {
      if (err.code === 'ENOENT') throw new Error(`${file} was not found on PATH (${err.message})`)
      const stderr = String(err.stderr ?? '')
      throw Object.assign(new Error(failureDetail(file, stderr) || err.message), { exitCode: err.code, stderr })
    },
  )
}

export const OFFLINE_UPDATES_ENV = 'CC_UPDATES_OFFLINE'

export const offlineUpdateMachine: UpdateMachine = {
  fetchLatest: async () => ({ ok: false, reason: `Updates are off for this host: ${OFFLINE_UPDATES_ENV} is set` }),
  run: async () => {},
  installedCopy: () => null,
  installedCopyVersion: () => null,
  globalPackage: async () => null,
}

export const realUpdateMachine: UpdateMachine = {
  fetchLatest: fetchLatestFromRegistry,
  run: runCommand,
  installedCopy: () => existingCopy(installedCopyPath()),
  installedCopyVersion: (copy) => readInstalledCopyVersion(copy),
  globalPackage: npmGlobalPackage,
}
