/**
 * What the update service (updates.ts) reaches of the machine: the registry, `npm i -g`, the global npm package and the
 * installed app copy, as the host's real ones and as a host a test started has them (#2299, #2301)
 */
import { createRequire } from 'node:module'
import { APP_SLUG, errorMessage, isNewerVersion } from '@cc/protocol'
import { HOST_PLATFORM, installedCopyPath, installedCopyVersionSource, npmMachine, type Platform } from './os.js'
import { resolveCommand, type ToolLaunch } from './tool-launch.js'
import { execText, execTextSync } from './os/exec.js'
import { realOs } from './os/real.js'

const { files } = realOs()
const join = (...parts: string[]) => realOs().paths.path.join(...parts)
const dirname = (path: string) => realOs().paths.path.dirname(path)
const existsSync = (path: string) => files.existsSync(path)
const readFileSync = (path: string, encoding: 'utf8') => files.readFileSync(path, encoding)

/** The registry is the update channel — no server of ours, no signing keys (same as the launcher) */
const REGISTRY_URL = `https://registry.npmjs.org/${APP_SLUG}/latest`

/** The registry's answer; failure is a value too, since throwing would force the caller to stop the app */
export type LatestResult = { ok: true; version: string } | { ok: false; reason: string }

const INSTALL_TIMEOUT_MS = 5 * 60 * 1000

/**
 * What the service reaches of the machine, each given and none defaulted (#2299): the registry, `npm i -g`, the global npm
 * package and the app copy. A defaulted one reached the real machine from any test that left it out, and a test passed or
 * failed by what was installed there. The host gets the real ones from `hostUpdateService`, a test fakes them
 * (`isolatedUpdateService`, `updates.test-helpers.ts`); a seam added here is required, so a type error finds every builder
 */
export type UpdateMachine = {
  fetchLatest: (timeoutMs: number) => Promise<LatestResult>
  run: (file: string, args: string[]) => Promise<void>
  installedCopy: () => string | null
  installedCopyVersion: (copy: string) => string | null
  globalPackage: () => Promise<GlobalPackage | null>
}

/**
 * The globally installed npm package: its launcher's path and version (null when unreadable), and this machine's platform
 * package as that launcher finds it (#2282): name and version (null when npm left it out), or null when the package lists none
 * for this machine
 */
export type GlobalPackage = { launcher: string; version: string | null; platform: { name: string; version: string | null } | null }

/**
 * The globally installed npm package, found by `npm root -g`; `install` runs its launcher by path, not `centralu` from PATH,
 * which on a hub-managed machine may be the hub's shim (`<data>/remote/bin`) whose `install` has no desktop app to copy
 */
async function npmGlobalPackage(): Promise<GlobalPackage | null> {
  const cmd = commandFor('npm', ['root', '-g'])
  const out = await execText(cmd.file, cmd.args, { timeoutMs: 60_000 }).then((r) => r.stdout, () => '')
  const root = out.trim().split(/\r?\n/).at(-1)?.trim()
  if (!root) return null
  const launcher = join(root, APP_SLUG, 'bin', `${APP_SLUG}.mjs`)
  if (!existsSync(launcher)) return null
  const manifest = join(root, APP_SLUG, 'package.json')
  return { launcher, version: packageVersion(manifest), platform: platformPackage(launcher, manifest, npmMachine()) }
}

/**
 * This machine's platform package (`@centralu/<os>-<arch>`) beside a launcher (#2282). The package's `optionalDependencies` say
 * which machines have one (the launcher's `TARGETS`, held to them by `tooling/launcher-platform.test.ts`): a machine it lists
 * none for has none by design. Found as the launcher does (`bundledApp`, `require.resolve`); npm skips an optional dependency
 * it could not fetch and exits 0, leaving the version null
 */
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
    const pkg: unknown = JSON.parse(readFileSync(file, 'utf8'))
    const deps = typeof pkg === 'object' && pkg !== null && 'optionalDependencies' in pkg ? pkg.optionalDependencies : null
    return typeof deps === 'object' && deps !== null ? { ...deps } : {}
  } catch {
    return {}
  }
}

export function existingCopy(path: string, platform: Platform = HOST_PLATFORM): string | null {
  if (!existsSync(path)) return null
  // A menu entry whose AppImage is gone (its package was uninstalled) is no copy: refreshing it would reinstall that
  const app = installedCopyVersionSource(path, platform)?.kind === 'menu-entry' ? menuEntryApp(path) : null
  return app !== null && !existsSync(app) ? null : path
}

const WELL_FORMED = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/

export function atLeast(version: string | null, than: string): boolean {
  return version !== null && WELL_FORMED.test(version) && !isNewerVersion(than, version)
}

/**
 * The version the installed copy carries, null when there is none to read (#645): how is the platform's answer
 * (`installedCopyVersionSource`); unreadable is unknown, and `keepsInstalledCopy` replaces a copy whose version is unknown or
 * malformed
 */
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
        : readFileSync(join(copy, source.name), 'utf8')
    return text.trim() || null
  } catch {
    return null
  }
}

function menuEntryApp(entry: string): string | null {
  try {
    return /^Exec="([^"]+)"/m.exec(readFileSync(entry, 'utf8'))?.[1] ?? null
  } catch {
    return null
  }
}

function packageVersion(file: string): string | null {
  try {
    const pkg: unknown = JSON.parse(readFileSync(file, 'utf8'))
    const version = typeof pkg === 'object' && pkg !== null && 'version' in pkg ? pkg.version : null
    return typeof version === 'string' && version.trim() ? version.trim() : null
  } catch {
    return null
  }
}

/**
 * Asks the registry; never throws, as its caller is a timer or a screen that must work offline. Reasons stay apart because they
 * send the person elsewhere: unreachable means check the network, 404 that looking will not help (renamed or unpublished)
 */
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
    return { ok: false, reason: 'Could not reach the registry — check the network' }
  }
}

/**
 * The program and arguments that run `file args` without a shell. On Windows `npm` and `centralu` are batch files: `execFile`
 * finds no bare `npm` (libuv tries `.com` and `.exe` only: ENOENT, the "Update failed" of every Windows build up to
 * 0.1.0-beta.12) and Node refuses a `.cmd` by path (EINVAL since CVE-2024-27980). The launcher's `update` uses a shell, but
 * `tool-launch.ts` already reads a batch file for the program it starts, so no argument passes through cmd.exe. Elsewhere `file
 * args` unchanged
 */
export function commandFor(
  file: string,
  args: string[],
  resolve: (file: string) => ToolLaunch = (f) => resolveCommand(f),
): { file: string; args: string[] } {
  const launch = resolve(file)
  return { file: launch.command, args: [...launch.args, ...args] }
}

/** npm's advice under every E404 ("you can also install from a tarball…"), with its blank 404 lines */
const NPM_404_NOTE = /^npm (?:error|ERR!) 404(?:\s+Note that you can also install from a|\s+tarball, folder, http url, or git (?:url|repo)\.)?$/i

/**
 * The line of a failed command's stderr that says why: npm puts its cause last, then a line on where its log went (passed over,
 * as is the advice under an E404, `NPM_404_NOTE`); the launcher (`centralu install`) puts its cause first and then "Quit it,
 * then run the command again", which reads wrong inside the app
 */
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

/**
 * A failed command in one line for the host log: its exit code and first line naming an error (npm's `npm error code
 * ENOTFOUND`), where `failureDetail` keeps npm's last line for the update line
 */
export function failureLine(e: unknown): string {
  const stderr = stderrOf(e)
  const code = e instanceof Error && 'exitCode' in e && (typeof e.exitCode === 'number' || typeof e.exitCode === 'string') ? `exit ${e.exitCode}: ` : ''
  const line = stderr.split(/\r?\n/).map((l) => l.trim()).find((l) => /\berr(?:or)?\b|ERR!/i.test(l) && !/complete log of this run/i.test(l))
  return `${code}${line ?? errorMessage(e)}`
}

export function runCommand(file: string, args: string[], resolve?: (file: string) => ToolLaunch): Promise<void> {
  const cmd = commandFor(file, args, resolve)
  // npm and the launcher are console programs; the run gives them no window, whatever console the host has
  return execText(cmd.file, cmd.args, { timeoutMs: INSTALL_TIMEOUT_MS }).then(
    () => undefined,
    (err: Error & { code?: unknown; stderr?: string }) => {
      if (err.code === 'ENOENT') throw new Error(`${file} was not found on PATH (${err.message})`)
      const stderr = String(err.stderr ?? '')
      throw Object.assign(new Error(failureDetail(file, stderr) || err.message), { exitCode: err.code, stderr })
    },
  )
}

/** Set to `1` by whatever starts a host for a test (`TEST_HOST_ENV`, updates.test-helpers.ts): that host gets `offlineUpdateMachine` whatever its stored settings (#2301) */
export const OFFLINE_UPDATES_ENV = 'CC_UPDATES_OFFLINE'

/** No registry and no npm: a check fails, an install runs nothing, and neither a global package nor an installed copy is found */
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
