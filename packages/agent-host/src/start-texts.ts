import { oneLineText } from '@cc/protocol'
import { call } from './call-shape.js'
import { firstLineOf } from './mail/rules.js'
import { label, shortId } from './session-ref.js'

/*
 * What a start says once it has a session or has none (design §13 W20, and its notice for a start that waited, design §12): one text
 * for the call's result and for the notice, so the two never drift.
 */

/** `note`: what the start could not check or chose instead of what was asked (an unchecked model, the difficulty's fallback) */
export type Started = { session: { id: string; name: string }; taskMail?: string; project: string | null; machine: string | null; worktree: boolean; note?: string }

/** W20: where the session went, and the task's mail, whose reply wakes the caller */
export function startedLine(r: Started): string {
  const where = `${r.project ? ` in ${r.project}` : ''}${r.machine ? ` on ${r.machine}` : ''}${r.worktree ? ', in a new worktree' : ''}`
  const task = r.taskMail ? `The task went to it as ${r.taskMail}, which needs its reply; you are woken when it answers, so meanwhile do other work or end your turn.` : 'Its reply comes to you by mail; meanwhile do other work or end your turn.'
  const note = r.note ? `\nNote: ${oneLineText(r.note, 400)}` : ''
  return `Started ${label(r.session)}${where}, as your child. ${task} When it has finished, archive it: ${call('sessions', 'archive', { sessionId: shortId(r.session.id) })}.${note}`
}

/** A start that waited and ended with no session */
export function notStartedLine(task: string, why: string): string {
  return `The session you started on ${JSON.stringify(firstLineOf(task, 100))} was not started: ${oneLineText(why, 600).replace(/\.$/, '')}. Needs no reply.`
}
