import { trustedJsonText } from '../json-value.js'
import { awayPhrase, machineAwayRefusal, notAsked, tryAgainAfter } from './remote-texts.js'
import type { ConsentTexts } from '../sessions/project-consents.js'
import type { FolderRefused, ProjectCreationTexts } from '../sessions/project-creation.js'
import type { ProjectChoice, ProjectLookupTexts } from '../sessions/project-lookup.js'
import type { ProjectRegistryTexts } from '../sessions/project-registry.js'
import { ASK_THE_PERSON } from './start-texts.js'
import { cardDenied, cardWithdrawn, questionWithdrawn, withoutStop } from '../tool-answers.js'

/* What a project lookup, project creation, the cross-project gate and the trust gate tell an agent, worded from the facts they pass */

/** Why no project was found by `ref`, with a line for each project named like it (W24) */
export const noProjectNamed = (ref: string, like: readonly string[]) =>
  `no project is named ${trustedJsonText(ref)}.${like.length ? ` Projects with similar names:\n${like.map((l) => `- ${l}`).join('\n')}` : ''}`

/** A project among several a name matches: its name, id and the machine it is on */
export const projectChoice = (p: ProjectChoice) => `${p.name} [${p.id}] on ${p.machine === null ? 'this computer' : `${p.machine}${p.away ? ` (which ${awayPhrase(p.away)})` : ''}`}`

export const PROJECT_LOOKUP_TEXTS: ProjectLookupTexts = {
  noProjectGiven: 'Specify a project (name or id)',
  noProjectNamed,
  projectsMissing: (ref, missing) => `${noProjectNamed(ref, [])} Not asked, and its projects may be missing: ${notAsked(missing.map((a) => a.said))}.`,
  projectMachineDown: (ref, machine, said) => machineAwayRefusal(machine, said, `"${ref}" cannot be created there`),
  projectAmbiguous: (choices) => `More than one project is called that; give its id: ${choices.map(projectChoice).join('; ')}`,
  projectAway: (one) => `${one.name} [${one.id}] is on ${one.machine}, which ${awayPhrase(one.away)}. ${tryAgainAfter(one.away)}`,
}

/** A refusal of create_project, add_project or create_app's project: one head, then why */
export const nothingWas = (nothing: 'added' | 'made', why: string) => `Nothing was ${nothing}: ${withoutStop(why)}.`

function folderWhy(f: FolderRefused): string {
  if (f.why !== 'project') return f.why === 'missing' ? `nothing is at ${f.where}` : `${f.where} is a file, not a folder`
  return `${f.where} is already the project ${JSON.stringify(f.project.name)} [${f.project.id}]`
}

export const PROJECT_CREATION_TEXTS: ProjectCreationTexts = {
  notDone: nothingWas,
  folderRefused: (f) => nothingWas('added', folderWhy(f)),
  folderChanged: (f) => nothingWas('added', `${folderWhy(f)}; it changed while the card stood`),
  projectCard: (decision, nothing) => (decision === 'deny' ? cardDenied() : cardWithdrawn(`nothing was ${nothing}`)),
  cloning: (git, where) => `Cloning ${git} into ${where}…`,
}

/** A command whose calling session went before it answered */
export const CALLER_GONE = 'The calling session is gone'

export const CONSENT_TEXTS: ConsentTexts = {
  callerGone: CALLER_GONE,
  projectGone: 'That project is no longer registered',
  reachAnswer: (from, to, decision) => {
    const label = to.machine ? `${to.project} on ${to.machine}` : to.project
    return decision === 'deny' ? `The person did not allow ${from} to reach ${label} this way. Do not ask again unless they tell you to.` : questionWithdrawn(`${label} was not reached`)
  },
}

export const REGISTRY_TEXTS: ProjectRegistryTexts = {
  untrusted: (project, boundary, toAgent) =>
    `Project "${project}" is not trusted, so ${boundary} is refused — ${toAgent ? `the person can trust it from the project menu. ${ASK_THE_PERSON}` : 'trust it from the project menu.'}`,
}
