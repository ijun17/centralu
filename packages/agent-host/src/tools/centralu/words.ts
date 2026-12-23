import type { ProposalRefused } from '../../sessions/assistant/port.js'
import type { ToolOutput } from '../../adapters/contract/tool-contract.js'
import type { LookupTexts } from '../../miniapps/port.js'
import type { Projects } from '../../projects/port.js'
import { shown } from '../../kernel/place-labels.js'
import { call } from '../../kernel/call-shape.js'
import { shortId } from '../../kernel/session-ref.js'

export const NO_WINDOW = 'This host has no window calls to make.'

export const notPlain = (what: string, give = 'it'): string => `${what} has a control or formatting character in it; give ${give} as plain text.`

export const unreachableNow = (who: string): string => `${who} is on a machine that cannot be reached just now; try again when it answers.`

export const notListed = (id: string): string => `No session ${shortId(id)} is listed; ${call('sessions', 'find')} shows them.`

export const NO_MACHINE_LINKED = 'No machine is linked to this computer'

export const noMachineCalled = (named: string) => `No linked machine is called ${JSON.stringify(named)}; list_machines names them`

export function awayLine(all: Projects, what: string): string[] {
  if (all.away === null) return [`The linked machines could not be read just now, so ${what} on them may be missing.`]
  return all.away.length ? [`Not listed: ${what} on ${all.away.map(shown).join(', ')}, which ${all.away.length === 1 ? 'is' : 'are'} not connected just now.`] : []
}

export const LOOKUP_TEXTS: LookupTexts = {
  noProjectArg: 'Give project: its name or id, from list_projects.',
  projectsCalled: (want, places) => `${places.length} projects are called ${shown(want)}: ${places.join(', ')}. Give its id.`,
  noProjectCalled: (want) => `No project is called ${shown(want)}; list_projects names them.`,
  appsListedBy: 'list_miniapp_grants',
  noAppArg: (listedBy) => `Give miniapp: its id or name, from ${listedBy}.`,
  noAppCalled: (named, project, listedBy) => `No Centralu mini app is called ${shown(named)}${project ? ` in ${shown(project.trim())}` : ''}; ${listedBy} names them.`,
  appsCalled: (named, labels) => `${labels.length} Centralu mini apps are called ${shown(named)}: ${labels.join(', ')}. Give project too.`,
}

function proposalRefusal(r: Exclude<ProposalRefused, { why: 'folderName' }>): string {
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

export function proposalAnswer(r: { ok: true } | { ok: false; refused: ProposalRefused }, o: { what: string; approved: string; after: string; until: string }): ToolOutput {
  if (!r.ok) {
    const { refused } = r
    return { text: refused.why === 'folderName' ? `Not proposed: "${refused.name}" is a name Windows does not allow for a folder — choose another name.` : `Could not propose it: ${proposalRefusal(refused)}`, isError: true }
  }
  return { text: `Proposed ${o.what}. An approval card appeared on screen, and once the person approves it, ${o.approved}; ${o.after}. ${o.until}` }
}
