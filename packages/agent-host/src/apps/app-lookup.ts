import type { ExternalAppInfo } from '@cc/protocol'
import { appPlaceLabel } from '../kernel/place-labels.js'
import type { ProjectFindTexts, Projects, SessionProjects } from '../projects/port.js'

/**
 * How the Assistant's commands find an app by the words the model gives (#1219): the window's own list (`apps.list`), a project
 * named with it found as projects find one (project-find.ts), and the refusals that name the way to list them. Shared by the
 * trust commands and the app upkeep commands, so one name means the same thing to both.
 */

/** A lookup's refusals, which the MCP module words (tools/centralu/words.ts): the project's (`ProjectFindTexts`) and the app's */
export type LookupTexts = ProjectFindTexts & {
  /** The command that lists the apps a trust command names */
  appsListedBy: string
  noAppArg(listedBy: string): string
  noAppCalled(named: string, project: string | undefined, listedBy: string): string
  appsCalled(named: string, labels: readonly string[]): string
}

/** The app an argument names: its id or name, in the named project when one is given; refused when several match. `listedBy` is the command that lists them, named in the refusal */
export type FindApp = (apps: readonly ExternalAppInfo[], all: Projects, named: string, project: string | undefined, texts: LookupTexts, listedBy?: string) => { app: ExternalAppInfo } | { error: string }

/** The app lookup over the projects' lookup of the named project (`find`), which the apps wire binds once */
export const appFinder = (find: SessionProjects['findProject']): FindApp => (apps, all, named, project, texts, listedBy = texts.appsListedBy) => {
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
  if (!matches.length) return { error: texts.noAppCalled(named.trim(), project, listedBy) }
  return { error: texts.appsCalled(named.trim(), matches.map((a) => appPlaceLabel(a, all))) }
}

/** The window's call for one app, routed to its machine as the window routes it */
export function onMachine(a: ExternalAppInfo): { machine?: string } {
  return a.machine ? { machine: a.machine } : {}
}
