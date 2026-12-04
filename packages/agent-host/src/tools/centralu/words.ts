import type { ProposalRefused } from '../../adapters/contract.js'
import type { ExternalAppInfo, ProjectInfo } from '@cc/protocol'
import type { LookupTexts, Projects } from '../../sessions/app-lookup.js'
import { projectLabel, projectShortId } from '../../session-ref.js'
import { plainQuoted } from '../../tool-answers.js'

/** A name as one quoted line the model reads (`plainQuoted`) */
export const shown = (name: string): string => plainQuoted(name)

/** Where a project is, when it is not on this computer */
export function whereText(p: { machine?: string | null }, machines: Map<string, string>): string {
  return p.machine ? ` on the linked machine ${shown(machines.get(p.machine) ?? p.machine)}` : ''
}

/** `web-shop (p_3f2a91c0)` and where it is: how every answer shows a project, with the short id `findProject` takes back */
export function projectPlace(p: Pick<ProjectInfo, 'id' | 'name' | 'machine'>, machines: Map<string, string>): string {
  return `${projectLabel(p)}${whereText(p, machines)}`
}

/** An app as one name: its title and id, and the project or user folder it is in */
export function appLabel(a: ExternalAppInfo, all: Projects): string {
  const title = a.name?.trim() ? a.name : a.appId
  const project = a.projectId ? all.projects.find((p) => p.id === a.projectId) : undefined
  const home = a.projectId ? (project ? `of the project ${shown(project.name)}` : `of the project (${projectShortId({ id: a.projectId })})`) : 'in the user folder'
  return `${shown(title)} (id ${shown(a.appId)}) ${home}${whereText(a, all.machines)}`
}

/** A list's closing line when a linked machine is not connected: what it keeps is not in the list, and the list must not read as complete */
export function awayLine(all: Projects, what: string): string[] {
  if (all.away === null) return [`The linked machines could not be read just now, so ${what} on them may be missing.`]
  return all.away.length ? [`Not listed: ${what} on ${all.away.map(shown).join(', ')}, which ${all.away.length === 1 ? 'is' : 'are'} not connected just now.`] : []
}

/** What a remembered consent of one project reaching another allows, in words */
export function consentWords(kind: 'delegate' | 'apps' | 'agents'): string {
  return kind === 'delegate' ? 'start sessions in' : kind === 'apps' ? 'attach the apps of' : 'start agents in'
}

/** How the trust, app upkeep and housekeeping commands refuse a project or app their words do not name (sessions/app-lookup.ts) */
export const LOOKUP_TEXTS: LookupTexts = {
  projectPlace,
  appLabel,
  noProjectArg: 'Give project: its name or id, from list_projects.',
  projectsCalled: (want, places) => `${places.length} projects are called ${shown(want)}: ${places.join(', ')}. Give its id.`,
  noProjectCalled: (want) => `No project is called ${shown(want)}; list_projects names them.`,
  appsListedBy: 'list_app_grants',
  noAppArg: (listedBy) => `Give app: its id or name, from ${listedBy}.`,
  noAppCalled: (named, project, listedBy) => `No app is called ${shown(named)}${project ? ` in ${shown(project.trim())}` : ''}; ${listedBy} names them.`,
  appsCalled: (named, labels) => `${labels.length} apps are called ${shown(named)}: ${labels.join(', ')}. Give project too.`,
}

/** Why propose_mcp_server or propose_skill was refused (ProposalRefused) */
export function proposalRefusal(r: ProposalRefused): string {
  switch (r.why) {
    case 'serverName':
      return r.error
    case 'installed':
      return `"${r.name}" is already installed`
    case 'pending':
      return `A proposal named "${r.name}" is already waiting for the person. It is never replaced while it waits: ask the person to dismiss it first, or propose under another name`
    case 'skillName':
      return 'The name must be alphanumeric characters, hyphens, and underscores, 32 characters or fewer'
    case 'empty':
      return 'The content is empty'
    case 'tooLong':
      return `The content is too long (${r.length} characters > ${r.max}) — keep only the essentials of the procedure`
    case 'skillExists':
      return `The "${r.name}" skill already exists — the person has to delete it first before it can be changed`
    case 'full':
      return `There are already ${r.max} skills — the system prompt budget is full, so suggest to the person that a less-used one be deleted`
  }
}
