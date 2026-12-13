import { isLocalBuildVersion, type InstalledVersion } from '@cc/protocol'
import { hostname } from 'node:os'
import { installCommand, readStep, type InstallResult } from '../src/machines/install.js'
import { handOver, type HostControl } from '../src/machines/update.js'

export type DevBuildOptions = {
  repo: string
  commit: string
  allowDirty: boolean
  protocol: number
  there: { current: InstalledVersion; previous: InstalledVersion | null }
}

export function isDevVersion(v: InstalledVersion | null | undefined): boolean {
  return !!v && (v.source?.kind === 'dev' || isLocalBuildVersion(v.version))
}

export async function devUpdateRemote(c: HostControl, o: DevBuildOptions): Promise<InstallResult> {
  c.step('build')
  const out = readStep(
    await c.exec(
      installCommand(c.spec, c.script, {
        action: 'dev',
        version: o.there.current.version,
        node: o.there.current.node,
        repo: o.repo,
        commit: o.commit,
        allowDirty: o.allowDirty,
        protocol: o.protocol,
        hub: `${hostname()} (pnpm remote-dev)`,
      }),
    ),
    'done',
    c.target,
  )
  const placed = JSON.parse(out) as Partial<InstallResult>
  const next = placed.installed
  if (!next) throw new Error(`Building on ${c.target} answered without saying what it placed`)
  const was = { current: placed.current ?? o.there.current, previous: placed.previous ?? o.there.previous }
  const keep = isDevVersion(was.current) ? was.previous : was.current
  return handOver(c, [next, was.current], { to: next, keep, was, saveStore: true })
}
