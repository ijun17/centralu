import { trustedJsonText } from '../json-value.js'
import { awayPhrase, awayRefusal, notAsked, tryAgainAfter } from './remote-texts.js'
import type { ConsentTexts } from '../sessions/project-consents.js'
import type { FolderRefused, ProjectCreationTexts } from '../sessions/project-creation.js'
import type { ProjectFailure } from '../dev-services/project-refusals.js'
import type { FolderNameProblem, GitSourceProblem } from '@cc/protocol'
import type { ProjectChoice, ProjectLookupTexts } from '../sessions/project-lookup.js'
import type { ProjectRegistryTexts } from '../sessions/project-registry.js'
import { ASK_THE_PERSON } from './start-texts.js'
import { cardWithdrawn, questionWithdrawn } from '../tool-answers.js'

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
  projectMachineDown: (ref, machine, said) => awayRefusal(machine, said, `"${ref}" cannot be created there`),
  projectAmbiguous: (choices) => `More than one project is called that; give its id: ${choices.map(projectChoice).join('; ')}`,
  projectAway: (one) => `${one.name} [${one.id}] is on ${one.machine}, which ${awayPhrase(one.away)}. ${tryAgainAfter(one.away)}`,
}

/** A refusal of create_project, add_project or create_app's project: one head, then why */
export const nothingWas = (nothing: 'added' | 'made', why: string) => `Nothing was ${nothing}: ${why.replace(/\.$/, '')}.`

function folderWhy(f: FolderRefused): string {
  if (f.why !== 'project') return f.why === 'missing' ? `nothing is at ${f.where}` : `${f.where} is a file, not a folder`
  return `${f.where} is already the project ${JSON.stringify(f.project.name)} [${f.project.id}]`
}

const NAME_PROBLEM: Record<FolderNameProblem, (n: string) => string> = {
  empty: () => 'the new folder needs a name',
  dots: (n) => `${n} is not a folder name`,
  separator: (n) => `the name ${n} is more than one folder (it has / or \\ in it)`,
  control: () => 'the name has a control character in it',
  too_long: (n) => `the name ${n} is too long for a folder`,
  device_name: (n) => `${n} is a name Windows keeps for a device`,
  windows_character: (n) => `the name ${n} has a character Windows does not allow in a folder name (< > : " | ? *)`,
  windows_end: (n) => `the name ${n} ends with a dot or a space, which Windows drops`,
}

function sourceProblem(p: { problem: GitSourceProblem['problem']; scheme?: string }): string {
  switch (p.problem) {
    case 'empty':
      return 'git is empty'
    case 'too_long':
      return 'it is too long'
    case 'transport_helper':
      return 'a transport helper (::) runs a command'
    case 'space_or_control':
      return 'it has a space or a control character in it'
    case 'leading_dash':
      return 'it starts with "-"'
    case 'scheme':
      return `${p.scheme ?? 'that'}:// addresses are not cloned`
    case 'not_an_address':
      return 'it is not an address'
    case 'no_host':
      return 'it names no host'
    case 'password':
      return "it has a password in it (the machine's own saved sign-in is used)"
    case 'no_repository':
      return 'it names no repository'
    case 'local_folder':
      return 'it is a local folder'
  }
}

const CLONE_FAILED = {
  no_git: 'git is not installed on that machine',
  timeout: 'it took too long and was stopped',
  sign_in: 'it needs a sign-in that machine does not have saved; the person can sign in to it there',
  no_branch: 'the repository has no such branch',
  unreachable: 'the host was not reached',
  no_repository: 'there is no repository there, or it is private and needs a sign-in',
} as const

/** Why a folder was not added or a project not made, from its fact */
function notDoneWhy(why: ProjectFailure): string {
  const q = trustedJsonText
  switch (why.reason) {
    case 'bad_name':
      return NAME_PROBLEM[why.problem](q(why.name))
    case 'not_full_path':
      return `${q(why.given)} is not a full path`
    case 'no_default_location':
      return 'this computer has no default location for a new project; give parent'
    case 'no_folder':
      return `there is no folder at ${q(why.path)}`
    case 'parent_is_file':
      return `${q(why.path)} is a file, not a folder`
    case 'name_taken':
      return `something named ${q(why.name)} is already in ${q(why.parent)}; give another name`
    case 'not_made':
      return `${q(why.path)} could not be made: ${why.cause}`
    case 'bad_source':
      return `the repository address is not one Centralu clones: ${sourceProblem(why)}. Give an https://, ssh:// or user@host:path address`
    case 'bad_branch':
      return `${q(why.branch)} is not a branch name`
    case 'no_folder_name':
      return 'the repository address gives no folder name; give name'
    case 'clone_failed':
      return `the clone of ${q(why.git)} failed: ${why.why === 'git' ? why.cause : CLONE_FAILED[why.why]}`
    case 'not_found':
      return 'it was not found'
    case 'other':
      return `it was refused (${why.word})`
    case 'failed':
      return why.cause
  }
}

export const PROJECT_CREATION_TEXTS: ProjectCreationTexts = {
  notDone: (nothing, why) => nothingWas(nothing, notDoneWhy(why)),
  folderRefused: (f) => nothingWas('added', folderWhy(f)),
  folderChanged: (f) => nothingWas('added', `${folderWhy(f)}; it changed while the card stood`),
  projectCard: (decision, nothing) => (decision === 'deny' ? 'The person did not approve it. Do not ask again unless they tell you to.' : cardWithdrawn(`nothing was ${nothing}`)),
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
