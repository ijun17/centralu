import { readFileSync, realpathSync } from 'node:fs'
import { parseCliVersion } from '@cc/protocol'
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

const realDeps = (): CliVersionDeps => ({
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

export async function installedCliVersion(name: string, packageName: string, deps: CliVersionDeps = realDeps()): Promise<string | null> {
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
