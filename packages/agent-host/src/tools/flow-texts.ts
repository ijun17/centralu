import { awayPhrase } from '../adapters/contract.js'
import { trustedJsonText } from '../json-value.js'
import { awayRefusal, tryAgainAfter } from '../links/machine-reach.js'
import type { FlowTexts, FolderRefused, ProjectChoice } from '../sessions/flow-texts.js'
import { cardWithdrawn } from '../tool-answers.js'

/** Why no project was found by `ref`, with a line for each project named like it (W24) */
export const noProjectNamed = (ref: string, like: readonly string[]) =>
  `no project is named ${trustedJsonText(ref)}.${like.length ? ` Projects with similar names:\n${like.map((l) => `- ${l}`).join('\n')}` : ''}`

const choice = (p: ProjectChoice) => `${p.name} [${p.id}] on ${p.machine === null ? 'this computer' : `${p.machine}${p.away ? ` (which ${awayPhrase(p.away)})` : ''}`}`

function folderRefused(f: FolderRefused): string {
  if (f.why !== 'project') return f.why === 'missing' ? `Nothing is at ${f.where}.` : `${f.where} is a file, not a folder.`
  return `${f.where} is already the project ${JSON.stringify(f.project.name)} [${f.project.id}].`
}

/** The sessions module's flows' refusals and notices, worded from the facts they pass (sessions/flow-texts.ts) */
export const FLOW_TEXTS: FlowTexts = {
  noMachineLinked: 'No machine is linked to this computer; leave machine out',
  noMachineNamed: (named) => `No linked machine is called ${named}; list_machines names them, and leaving machine out means this computer`,
  ownSettings: 'The person changes its own settings',
  noSuchSession: (id) => `No such session: ${id}`,
  appMadeHere: 'an app is made in a project of this computer.',
  noProjectGiven: 'Specify a project (name or id)',
  noProjectNamed,
  projectsMissing: (ref, missing) => `${noProjectNamed(ref, [])} Not asked, and its projects may be missing: ${missing.map((a) => `${a.machine} (${a.why})`).join(', ')}.`,
  projectMachineDown: (ref, machine, why) => awayRefusal(machine, why, `"${ref}" cannot be created there`),
  projectAmbiguous: (choices) => `More than one project is called that; give its id: ${choices.map(choice).join('; ')}`,
  projectAway: (one) => `${one.name} [${one.id}] is on ${one.machine}, which ${awayPhrase(one.away)}. ${tryAgainAfter(one.away)}`,
  folderRefused,
  folderChanged: (f) => `${folderRefused(f)} It changed while the card stood, so nothing was added.`,
  projectCard: (decision, nothing) => (decision === 'deny' ? 'The person did not approve it. Do not ask again unless they tell you to.' : cardWithdrawn(`nothing was ${nothing}`)),
  cloning: (git, where) => `Cloning ${git} into ${where}…`,
}
