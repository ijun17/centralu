import type { MiniappInfo } from '@cc/protocol'
import { appPlaceLabel } from '../../kernel/place-labels.js'
import type { ProjectFindTexts, Projects, SessionProjects } from '../../projects/port.js'

export type LookupTexts = ProjectFindTexts & {
  appsListedBy: string
  noAppArg(listedBy: string): string
  noAppCalled(named: string, project: string | undefined, listedBy: string, away: Projects['away']): string
  appsCalled(named: string, labels: readonly string[]): string
}

export type FindMiniapp = (apps: readonly MiniappInfo[], all: Projects, named: string, project: string | undefined, texts: LookupTexts, listedBy?: string) => { app: MiniappInfo } | { error: string }

export const miniappFinder = (find: SessionProjects['findProject']): FindMiniapp => (apps, all, named, project, texts, listedBy = texts.appsListedBy) => {
  const want = named.trim().toLowerCase()
  if (!want) return { error: texts.noAppArg(listedBy) }
  let pool = apps
  if (project?.trim()) {
    const found = find(all, project, texts)
    if ('error' in found) return { error: found.error }
    pool = apps.filter((a) => a.projectId === found.project.id && (a.machine ?? null) === (found.project.machine ?? null))
  }
  const byId = pool.filter((a) => a.appId.toLowerCase() === want)
  const matches = byId.length ? byId : pool.filter((a) => (a.name ?? '').trim().toLowerCase() === want)
  const only = matches[0]
  if (matches.length === 1 && only) return { app: only }
  if (!matches.length) return { error: texts.noAppCalled(named.trim(), project, listedBy, all.away) }
  return { error: texts.appsCalled(named.trim(), matches.map((a) => appPlaceLabel(a, all))) }
}

export function onMachine(a: MiniappInfo): { machine?: string } {
  return a.machine ? { machine: a.machine } : {}
}
