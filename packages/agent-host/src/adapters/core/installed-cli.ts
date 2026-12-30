import { isNewerVersion } from '@cc/protocol'
import type { Os } from '../../os/port.js'
import type { ToolLaunch } from '../../os/rules.js'
import { execText } from '../../os/exec.js'
import { updateItself, type UpdateRun } from '../self-update.js'

type InstalledCli = { launch: ToolLaunch; version: string }

export async function installedCli(launch: ToolLaunch | null, versionOf: (said: string) => string | null, os: Pick<Os, 'processes'>): Promise<InstalledCli | null> {
  if (!launch) return null
  const said = await execText(launch.command, [...launch.args, '--version'], { timeoutMs: 20_000 }, os).then((r) => r.stdout.trim(), () => '')
  const version = versionOf(said)
  return version ? { launch, version } : null
}

export const needsNewer = (name: string, oldest: string, version: string, step: string): string | null =>
  isNewerVersion(oldest, version) ? `Centralu needs ${name} ${oldest} or newer. This is ${version}. ${step}` : null

export async function updateCli(launch: ToolLaunch | null, installed: () => Promise<InstalledCli | null>, run: UpdateRun): Promise<string | null> {
  if (!launch) return null
  return updateItself({ launch: { command: launch.command, args: [...launch.args, 'update'] }, run, version: async () => (await installed())?.version ?? null })
}
