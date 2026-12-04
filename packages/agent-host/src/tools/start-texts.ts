import { oneLineText } from '@cc/protocol'
import { call } from '../call-shape.js'
import { firstLineOf } from '../mail/rules.js'
import { label, shortId } from '../session-ref.js'
import type { Started, StartTexts, StartTold } from '../sessions/start-facts.js'

/*
 * What a start says once it has a session or has none (design §13 W20, and its notice for a start that waited, design §12): one text
 * for the call's result and for the notice, so the two never drift. The sessions module passes the facts (sessions/start-facts.ts).
 */

/** W20: where the session went, and the task's mail, whose reply wakes the caller */
export function startedText(r: Started): string {
  const where = `${r.project ? ` in ${r.project}` : ''}${r.machine ? ` on ${r.machine}` : ''}${r.worktree ? ', in a new worktree' : ''}`
  const task = r.taskMail ? `The task went to it as ${r.taskMail}, which needs its reply; you are woken when it answers, so meanwhile do other work or end your turn.` : 'Its reply comes to you by mail; meanwhile do other work or end your turn.'
  const note = r.note ? `\nNote: ${oneLineText(r.note, 400)}` : ''
  return `Started ${label(r.session)}${where}, as your child. ${task} When it has finished, archive it: ${call('sessions', 'archive', { sessionId: shortId(r.session.id) })}.${note}`
}

export const START_TEXTS: StartTexts = {
  told: (t: StartTold) =>
    'started' in t
      ? startedText(t.started)
      : `The session you started on ${JSON.stringify(firstLineOf(t.notStarted.task, 100))} was not started: ${oneLineText(t.notStarted.why, 600).replace(/\.$/, '')}. Needs no reply.`,
  levelHeld: ({ level }) => {
    const where = level !== null ? `you are at level ${level} of your project, the deepest the person allows` : 'your level could not be read, so you are held at the deepest the person allows'
    return `${where}. Do the work yourself, or say in your reply what is needed; the person can raise the limit.`
  },
}
