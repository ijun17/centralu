import { frameField, oneLineText } from '@cc/protocol'
import type { AskedHere } from '../sessions/ask-project.js'
import type { MachineAskTexts } from '../sessions/machine-asks.js'
import { questionWithdrawn } from '../tool-answers.js'

/* What a linked machine's session reads when it asks this computer's projects, worded from the facts sessions/machine-asks.ts passes */

const asked = (to: AskedHere) => `${to.project} on ${to.here}`

/**
 * Said in every frame whose final message goes back as the answer (#2183): the asker can tell a checked claim from an assumed
 * one, and a part of the task left undone from a done one (#2488: planned work lost when no answer named it)
 */
const ANSWER_GROUNDS =
  "In your answer, say what each claim rests on (a file, a command's output, a message) and mark what you did not check as unchecked. " +
  'Name each part of the task you did not do, with the issue that carries it or why it was dropped.'

/**
 * The asked session cannot see the caller: its final text is all the caller reads, and a file it does not name by its absolute path
 * is one the caller cannot find. Names are one line (`frameField`) as JSON strings, so a `"` or `\` cannot close the quote (#1186)
 */
function askFrame(from: { project: string; name: string; machine: string }, task: string): string {
  const project = `${oneLineText(from.project, 120) || 'a project'} on ${from.machine}`
  const who = ` It is the session ${JSON.stringify(frameField(`${oneLineText(from.name, 120) || 'A session'} on ${from.machine}`))}.`
  return [
    `[A session in the project "${frameField(project)}" asks this project, through Centralu.${who} ` +
      `Your final message goes back to it as the answer: keep it short, and name every file it should read by its absolute path. ${ANSWER_GROUNDS}]`,
    '',
    task,
  ].join('\n')
}

export const MACHINE_ASK_TEXTS: MachineAskTexts = {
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
  // Past 6,000 characters the head and the tail are kept: a report puts its findings first and the paths last
  answer: (text, session) => {
    if (text.length <= 6000) return text
    return `${text.slice(0, 4500)}\n…[${text.length - 5700} characters cut here; the whole answer is in the session "${session}"]…\n${text.slice(-1200)}`
  },
  askSessionGone: (to, session) => `The session "${session}" in ${asked(to)} is no longer available; nothing was sent.`,
  askNotHanded: (to, error) => `Could not hand the task to ${asked(to)}: ${error}`,
  askNoSession: (to, wanted, sessions) => {
    // The name is the caller's own text, so it goes into the refusal on one line (#120)
    const list = sessions.map((s) => JSON.stringify({ id: s.id, name: oneLineText(s.name, 200), state: s.state, lastActive: s.lastActive })).join('\n')
    return sessions.length
      ? `${wanted ? `No unique ordinary session named "${oneLineText(wanted, 120)}" in ${asked(to)}. ` : ''}Name a session with the session argument. Sessions (name, state, last active):\n${list}`
      : `${asked(to)} has no ordinary session. The person has to open one there; this call cannot create one.`
  },
  askFrame,
  askDidNotFinish: (to, session, failed) => `${to.project}'s session "${session}" on ${to.here} did not finish: ${failed}. Tell the person, or ask again with a clearer task.`,
}
