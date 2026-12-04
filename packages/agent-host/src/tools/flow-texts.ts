import { awayPhrase } from '../adapters/contract.js'
import { trustedJsonText } from '../json-value.js'
import { awayRefusal, tryAgainAfter } from '../links/machine-reach.js'
import type { AskedHere, FlowTexts, FolderRefused, ProjectChoice } from '../sessions/flow-texts.js'
import { oneLineText } from '@cc/protocol'
import { cardWithdrawn, questionWithdrawn } from '../tool-answers.js'

/** Why no project was found by `ref`, with a line for each project named like it (W24) */
export const noProjectNamed = (ref: string, like: readonly string[]) =>
  `no project is named ${trustedJsonText(ref)}.${like.length ? ` Projects with similar names:\n${like.map((l) => `- ${l}`).join('\n')}` : ''}`

const choice = (p: ProjectChoice) => `${p.name} [${p.id}] on ${p.machine === null ? 'this computer' : `${p.machine}${p.away ? ` (which ${awayPhrase(p.away)})` : ''}`}`

const asked = (to: AskedHere) => `${to.project} on ${to.here}`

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
  callerGone: 'The calling session is gone',
  projectGone: 'That project is no longer registered',
  reachAnswer: (from, to, decision) => {
    const label = to.machine ? `${to.project} on ${to.machine}` : to.project
    return decision === 'deny' ? `The person did not allow ${from} to reach ${label} this way. Do not ask again unless they tell you to.` : questionWithdrawn(`${label} was not reached`)
  },
  updatesUnavailable: 'Update checks are unavailable',
  applyUnavailable: 'Applying updates is unavailable on this host',
  appAgentCannotApply: 'An agent an app started cannot apply Centralu updates.',
  safeCannotApply: "This session's preset is safe, which cannot relaunch Centralu. Tell the person the update is ready to apply from the update line; do not ask again unless they tell you to.",
  applyAnswer: (decision) =>
    decision === 'deny' ? 'The person did not allow this session to apply the Centralu update. Do not ask again unless they tell you to.' : questionWithdrawn('nothing was relaunched'),
  busyWhileAsked: 'Something started running while the windows were asked, so nothing was relaunched. Call again to be asked.',
  asksOff: ({ here, machine }) => `${here} does not let sessions on ${machine} ask its projects. The person can turn that on in Settings → Machines on ${here}.`,
  noMailHere: (here) => `${here} takes work from another computer only by mail, and its mail is not running.`,
  noProjectHere: ({ wanted, here, projects }) => `No project named "${oneLineText(wanted, 120)}" on ${here}. Its projects are: ${projects.join(', ') || 'none'}.`,
  askStillWorking: (to, session) => `${asked(to)} is still working on your last task in the session "${session}". Its answer comes to you when it ends.`,
  askGiveTask: (to, session) => `Give a task: what ${asked(to)} / ${session} should do.`,
  askProjectRemoved: (to) => `${to.project} was removed from ${to.here}, so it was not reached.`,
  askAnswer: (to, decision) =>
    decision === 'deny' ? `The person did not allow this session to ask ${asked(to)}. Do not ask again unless they tell you to.` : questionWithdrawn(`${asked(to)} was not reached`),
  asksTurnedOff: (to, machine) => `${to.here} no longer lets sessions on ${machine} ask its projects, so ${asked(to)} was not reached.`,
  cancelled: 'The call was cancelled before delivery',
  askSessionGone: (to, session) => `The session "${session}" in ${asked(to)} is no longer available; nothing was sent.`,
  askNotHanded: (to, error) => `Could not hand the task to ${asked(to)}: ${error}`,
  askDidNotFinish: (to, session, failed) => `${to.project}'s session "${session}" on ${to.here} did not finish: ${failed}. Tell the person, or ask again with a clearer task.`,
}
