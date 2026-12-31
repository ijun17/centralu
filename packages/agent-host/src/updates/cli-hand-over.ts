import { isNewerVersion } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import type { UpdateRun } from '../adapters/self-update.js'
import { newerOnNpm } from '../adapters/cli-version.js'
import { execText } from '../os/exec.js'
import type { Os } from '../os/port.js'
import { realOs } from '../os/real.js'

export type CliNotUpdated = {
  label: string
  installed: string | null
  newest: string
  path: string
  why: string
  pnpmPackage: string | null
  output: { out: string; err: string } | null
}

type CopyOs = Pick<Os, 'files' | 'paths' | 'processes' | 'tools'>

export async function installedWithPnpm(path: string, os: CopyOs = realOs()): Promise<boolean> {
  const pnpm = os.tools.find('pnpm')
  if (!pnpm) return false
  const folder = os.paths.path.dirname(path)
  const { command, args } = os.tools.resolve(pnpm)
  try {
    const { stdout } = await execText(command, [...args, 'bin', '-g'], { timeoutMs: 20_000, cwd: folder }, os)
    return os.files.realpathSync(stdout.trim()) === os.files.realpathSync(folder)
  } catch {
    return false
  }
}

type CliUpdate = { update(): Promise<string | null>; failed(why: string, installed: string | null): Promise<void> }

export function cliUpdate(
  adapter: Pick<AgentAdapter, 'descriptor' | 'npm' | 'installedVersion' | 'update'>,
  o: { run: UpdateRun; output: { out: string; err: string }; tell: (notUpdated: CliNotUpdated) => void; os?: CopyOs },
): Partial<CliUpdate> {
  const { npm } = adapter
  const ownUpdate = adapter.update?.bind(adapter)
  if (!ownUpdate) return {}
  const { label } = adapter.descriptor
  let path: string | null = null
  let withPnpm = false
  let ran = false
  return {
    async update() {
      if (npm?.since) {
        const installed = await adapter.installedVersion?.()
        if (!installed || isNewerVersion(npm.since, installed)) return null
      }
      path = npm?.path() ?? null
      withPnpm = !!npm?.notWithPnpm && path !== null && (await installedWithPnpm(path, o.os))
      if (!npm || !withPnpm) {
        return ownUpdate((launch) => {
          ran = true
          return o.run(launch)
        })
      }
      const newer = await newerOnNpm(npm.package, (await adapter.installedVersion?.()) ?? null)
      if (!newer) return null
      return newer.ok ? `Centralu did not run ${label}'s own update, because ${npm.notWithPnpm}` : newer.reason
    },
    async failed(why, installed) {
      if (!npm || !path) return
      const newer = await newerOnNpm(npm.package, installed)
      if (!newer?.ok) return
      o.tell({ label, installed, newest: newer.version, path, why, pnpmPackage: withPnpm ? npm.package : null, output: ran ? o.output : null })
    },
  }
}
