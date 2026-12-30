import { trustedJsonText } from '../kernel/json-value.js'
import { awayPhrase, awayRefusal, tryAgainAfter } from '../links/machine-reach.js'
import { notAsked } from './remote-texts.js'
import type { FolderRefused, ProjectChoice, ProjectCreationTexts, ProjectLookupTexts, ProjectRegistryTexts } from '../projects/port.js'
import { ASK_THE_PERSON } from './start-texts.js'
import { NO_MACHINE_LINKED, noMachineCalled } from './centralu/words.js'
import { cardDenied, cardWithdrawn, withoutStop } from '../kernel/tool-answers.js'

export const noProjectNamed = (ref: string, like: readonly string[]) =>
  `no project is named ${trustedJsonText(ref)}.${like.length ? ` Projects with similar names:\n${like.map((l) => `- ${l}`).join('\n')}` : ''}`

export const projectChoice = (p: ProjectChoice) => `${p.name} [${p.id}] on ${p.machine === null ? 'this computer' : `${p.machine}${p.away ? ` (which ${awayPhrase(p.away)})` : ''}`}`

export const PROJECT_LOOKUP_TEXTS: ProjectLookupTexts = {
  noProjectGiven: 'Specify a project (name or id)',
  noProjectNamed,
  projectsMissing: (ref, missing) => `${noProjectNamed(ref, [])} Not asked, and its projects may be missing: ${notAsked(missing.map((a) => a.said))}.`,
  projectMachineDown: (ref, machine, said) => awayRefusal(machine, said, `"${ref}" cannot be created there`),
  projectAmbiguous: (choices) => `More than one project is called that; give its id: ${choices.map(projectChoice).join('; ')}`,
  projectAway: (one) => `${one.name} [${one.id}] is on ${one.machine}, which ${awayPhrase(one.away)}. ${tryAgainAfter(one.away)}`,
}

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
  noMachineLinked: (nothing) => nothingWas(nothing, `${NO_MACHINE_LINKED}; leave machine out`),
  noMachineNamed: (named, nothing) => nothingWas(nothing, `${noMachineCalled(named)}, and leaving machine out means this computer`),
}

export const CALLER_GONE = 'The calling session is gone'

export const REGISTRY_TEXTS: ProjectRegistryTexts = {
  untrusted: (project, boundary, toAgent) =>
    `Project "${project}" is not trusted, so ${boundary} is refused — ${toAgent ? `the person can trust it from the project menu. ${ASK_THE_PERSON}` : 'trust it from the project menu.'}`,
}
