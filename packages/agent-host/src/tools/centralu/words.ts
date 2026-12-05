import type { ProposalRefused } from '../../adapters/contract.js'
import type { ToolOutput } from '../../apps/contract.js'
import type { LookupTexts, Projects } from '../../sessions/app-lookup.js'
import { shown } from '../../place-labels.js'
import { call } from '../../call-shape.js'
import { shortId } from '../../session-ref.js'

/** What a command answers on a host with no window to call */
export const NO_WINDOW = 'This host has no window calls to make.'

/** A value refused for a control or formatting character (`what` names it), and what to give instead */
export const notPlain = (what: string, give = 'it'): string => `${what} has a control or formatting character in it; give ${give} as plain text.`

/** A session on a linked machine that does not answer now (`who`: how the answer names it) */
export const unreachableNow = (who: string): string => `${who} is on a machine that cannot be reached just now; try again when it answers.`

/** How a refusal that names no linked machine begins, for every command that takes one */
/** A session id no list holds: the sessions tool's find shows which do */
export const notListed = (id: string): string => `No session ${shortId(id)} is listed; ${call('sessions', 'find')} shows them.`

export const NO_MACHINE_LINKED = 'No machine is linked to this computer'

/** How a refusal of a machine name no linked machine has begins, for every command that takes one */
export const noMachineCalled = (named: string) => `No linked machine is called ${JSON.stringify(named)}; list_machines names them`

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
  noProjectArg: 'Give project: its name or id, from list_projects.',
  projectsCalled: (want, places) => `${places.length} projects are called ${shown(want)}: ${places.join(', ')}. Give its id.`,
  noProjectCalled: (want) => `No project is called ${shown(want)}; list_projects names them.`,
  appsListedBy: 'list_app_grants',
  noAppArg: (listedBy) => `Give app: its id or name, from ${listedBy}.`,
  noAppCalled: (named, project, listedBy) => `No app is called ${shown(named)}${project ? ` in ${shown(project.trim())}` : ''}; ${listedBy} names them.`,
  appsCalled: (named, labels) => `${labels.length} apps are called ${shown(named)}: ${labels.join(', ')}. Give project too.`,
}

/** Why propose_mcp_server or propose_skill was refused (ProposalRefused) */
function proposalRefusal(r: ProposalRefused): string {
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

/**
 * The answer to a proposal the person approves on a card (a skill, an MCP server): why it could not be made, or what approval does,
 * what the session finds after its restart, and what holds until then
 */
export function proposalAnswer(r: { ok: true } | { ok: false; refused: ProposalRefused }, o: { what: string; approved: string; after: string; until: string }): ToolOutput {
  if (!r.ok) return { text: `Could not propose it: ${proposalRefusal(r.refused)}`, isError: true }
  return { text: `Proposed ${o.what}. An approval card appeared on screen, and once the person approves it, ${o.approved} and this session restarts; after the restart, the conversation continues and ${o.after}. ${o.until}` }
}
