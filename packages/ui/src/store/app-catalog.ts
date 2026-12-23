import { useMemo } from 'react'
import { appKeyOf } from '@cc/core'
import type { ExternalAppInfo } from '@cc/protocol/client'
import type { ProjectMiniapp } from './appKeys.js'
import { isApp, useStore } from './store.js'
import { appTitleOf, machineNameOf } from './names.js'

export type AppStatusView = {
  label: string
  reason: string | null
  runnable: boolean
  tone: 'quiet' | 'busy' | 'alert'
}

export type ExternalCatalogApp = {
  kind: 'external'
  key: string
  appId: string
  projectId: string
  title: string
  info: ProjectMiniapp
  status: AppStatusView
}

export type AppCatalog = {
  external: ExternalCatalogApp[]
  byProject: Record<string, ExternalCatalogApp[]>
}

export const UNTRUSTED_REASON = "This project isn't trusted, so its mini apps don't run."

type MachineNames = Readonly<Record<string, { name: string }>>

export function appStatus(info: ExternalAppInfo, machines: MachineNames = {}): AppStatusView {
  if (info.off === true && info.status === 'stopped') {
    const where = info.machine ? `${machineNameOf(machines, info.machine)}, so it does not start there` : 'this computer, so it does not start here'
    return { label: 'Off', reason: `It is turned off on ${where}. Turn it on in Settings → Mini apps.`, runnable: false, tone: 'quiet' }
  }
  switch (info.status) {
    case 'running':
      return { label: 'Running', reason: null, runnable: true, tone: 'quiet' }
    case 'stopped':
      return { label: 'Stopped', reason: null, runnable: true, tone: 'quiet' }
    case 'starting':
      return { label: 'Starting', reason: null, runnable: true, tone: 'busy' }
    case 'crashed':
      return { label: 'Crashed', reason: info.error, runnable: true, tone: 'alert' }
    case 'failed':
      return { label: 'Failed', reason: info.error ?? 'It failed to start several times in a row.', runnable: false, tone: 'alert' }
    case 'untrusted':
      return { label: 'Not trusted', reason: UNTRUSTED_REASON, runnable: false, tone: 'quiet' }
    case 'unconfirmed':
      return {
        label: !info.imported || info.imported.confirmedAt ? 'Needs review' : 'Not enabled',
        reason: info.error ?? 'This mini app was imported and is not enabled yet.',
        runnable: false,
        tone: 'alert',
      }
    case 'invalid':
      return { label: 'Invalid', reason: info.error ?? 'The mini app manifest could not be read.', runnable: false, tone: 'alert' }
  }
}

const byTitle = (a: ExternalCatalogApp, b: ExternalCatalogApp) => a.title.localeCompare(b.title) || a.appId.localeCompare(b.appId)

export function buildCatalog(external: readonly ProjectMiniapp[], machines: MachineNames = {}): AppCatalog {
  const ext: ExternalCatalogApp[] = external.map((info) => ({
    kind: 'external',
    key: appKeyOf(info.projectId, info.appId),
    appId: info.appId,
    projectId: info.projectId,
    title: appTitleOf(info),
    info,
    status: appStatus(info, machines),
  }))
  ext.sort(byTitle)
  const byProject: Record<string, ExternalCatalogApp[]> = {}
  for (const a of ext) (byProject[a.projectId] ??= []).push(a)
  return { external: ext, byProject }
}

export function catalogByKey(external: readonly ProjectMiniapp[]): Map<string, ExternalCatalogApp> {
  return new Map(buildCatalog(external).external.map((a) => [a.key, a] as const))
}

export function useAppCatalog(): AppCatalog {
  const external = useStore((s) => s.externalApps)
  const machines = useStore((s) => s.machines)
  return useMemo(() => buildCatalog(external, machines), [external, machines])
}

const NONE: ExternalCatalogApp[] = []

export function useProjectApps(projectId: string): ExternalCatalogApp[] {
  const external = useStore((s) => s.externalApps)
  const machines = useStore((s) => s.machines)
  return useMemo(() => buildCatalog(external, machines).byProject[projectId] ?? NONE, [external, machines, projectId])
}

export function useExternalApp(projectId: string | null, appId: string): ExternalCatalogApp | undefined {
  const external = useStore((s) => s.externalApps)
  const machines = useStore((s) => s.machines)
  return useMemo(() => {
    const info = external.find((a) => isApp(a, projectId, appId))
    return info ? buildCatalog([info], machines).external[0] : undefined
  }, [external, machines, projectId, appId])
}

export function viewMustClose(info: ExternalAppInfo): boolean {
  return info.status === 'untrusted' || info.status === 'invalid' || info.status === 'unconfirmed' || info.off === true
}

export { appCanLines, usesLines } from './uses-lines.js'
