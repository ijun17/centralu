import { readFileSync, realpathSync } from 'node:fs'
import { isNewerVersion, parseCliVersion, REGISTRY_UNREACHABLE } from '@cc/protocol'
import { whichTool } from '../env-path.js'
import { HOST_PLATFORM, pathsOf, traitsFor } from '../os.js'
import { launchFor, type ToolLaunch } from '../tool-launch.js'
import { execText } from '../os/exec.js'


export type CliVersionDeps = {
  platform: NodeJS.Platform
  which: (name: string) => string | null
  launch: (path: string) => ToolLaunch
  realpath: (path: string) => string
  read: (path: string) => string
  run: (command: string, args: string[]) => Promise<string>
}

const versionReads = (): CliVersionDeps => ({
  platform: HOST_PLATFORM,
  which: (name) => whichTool(name),
  launch: (path) => launchFor(path),
  realpath: (path) => realpathSync(path),
  read: (path) => readFileSync(path, 'utf8'),
  run: async (command, args) => (await execText(command, args, { timeoutMs: 5000 })).stdout,
})

const PACKAGE_DEPTH = 3

export function npmPackageVersion(file: string, packageName: string, deps: Pick<CliVersionDeps, 'platform' | 'realpath' | 'read'>): string | null {
  const path = pathsOf(deps.platform)
  let real = file
  try {
    real = deps.realpath(file)
  } catch {}
  let dir = path.dirname(real)
  for (let i = 0; i < PACKAGE_DEPTH; i++) {
    try {
      const pkg = JSON.parse(deps.read(path.join(dir, 'package.json'))) as { name?: unknown; version?: unknown }
      if (pkg.name === packageName && typeof pkg.version === 'string' && pkg.version) return pkg.version
    } catch {}
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  return null
}

export async function installedCliVersion(name: string, packageName: string, deps: CliVersionDeps = versionReads()): Promise<string | null> {
  const found = deps.which(name)
  if (!found) return null
  const launch = deps.launch(found)
  const file = launch.args[0] ?? launch.command
  const fromNpm = npmPackageVersion(file, packageName, deps)
  if (fromNpm) return fromNpm
  const path = pathsOf(deps.platform)
  let real = file
  try {
    real = deps.realpath(file)
  } catch {}
  const named = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.exec(path.basename(real).replace(/\.exe$/i, ''))
  if (named) return named[0]
  if (traitsFor(deps.platform).locksRunningPrograms) return null
  try {
    return parseCliVersion(await deps.run(launch.command, [...launch.args, '--version']))
  } catch {
    return null
  }
}

const RELEASE = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z.-]{1,64})?$/

export type LatestResult = { ok: true; version: string } | { ok: false; reason: string }

export async function latestOnNpm(name: string, timeoutMs: number): Promise<LatestResult> {
  try {
    const res = await fetch(`https://registry.npmjs.org/${name}/latest`, { signal: AbortSignal.timeout(timeoutMs) })
    if (res.status === 404) return { ok: false, reason: `${name} is not on the registry` }
    if (!res.ok) return { ok: false, reason: `The registry answered ${res.status}` }
    const body: unknown = await res.json()
    const version = typeof body === 'object' && body !== null && 'version' in body ? body.version : undefined
    return typeof version === 'string' && RELEASE.test(version)
      ? { ok: true, version }
      : { ok: false, reason: 'The registry answered in an unexpected shape' }
  } catch {
    return { ok: false, reason: REGISTRY_UNREACHABLE }
  }
}

const NEWER_TIMEOUT_MS = 8_000

export async function newerOnNpm(name: string, installed: string | null): Promise<LatestResult | null> {
  const latest = await latestOnNpm(name, NEWER_TIMEOUT_MS)
  return latest.ok && installed !== null && !isNewerVersion(latest.version, installed) ? null : latest
}
