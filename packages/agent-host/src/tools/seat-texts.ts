import type { LocalPortsTexts } from '../sessions/port.js'
import type { MailSessionTexts } from '../mail/port.js'
import type { UpdatesAskedTexts } from '../updates/port.js'
import { questionWithdrawn } from '../kernel/tool-answers.js'
import { CALLER_GONE } from './project-texts.js'
import { call, FILL } from '../kernel/call-shape.js'

/* What the update commands, a task's mail and the session ports tell an agent, worded from the facts they pass */

export const UPDATES_ASKED_TEXTS: UpdatesAskedTexts = {
  updatesUnavailable: 'Update checks are unavailable',
  applyUnavailable: 'Applying updates is unavailable on this host',
  callerGone: CALLER_GONE,
  appAgentCannotApply: 'An agent an app started cannot apply Centralu updates.',
  applyAnswer: (decision) =>
    decision === 'deny' ? 'The person did not allow this session to apply the Centralu update. Do not ask again unless they tell you to.' : questionWithdrawn('nothing was relaunched'),
  busyWhileAsked: 'Something started running while the windows were asked, so nothing was relaunched. Call again to be asked.',
}

export const MAIL_SESSION_TEXTS: MailSessionTexts = {
  takesNoMail: (session) => `"${session}" takes no mail on this host.`,
  mailNotSent: (session, error) => `Could not send it to "${session}": ${error}`,
}

/** Said to a session that names itself in `sessions model` (`ChangeRefusal` 'self', tools/roles.ts); its Instead names a live starter only */
export const OWN_MODEL = 'a session does not change its own model or effort.'

/**
 * A refused `sessions model` (`ChangeRefusal`, tools/roles.ts) as [why, Instead]: `target` is the session named, `starter` the live session
 * to mail (the caller's own starter for 'self', the target's otherwise), absent when it is archived or the person started it
 */
export function modelRefusal(refused: 'self' | 'notBelow', target: { label: string; personStarted: boolean }, starter: string | null): [string, string] {
  const mailStarter = (whose: string) => (starter ? `mail ${whose}, ${call('mail', 'send', { to: starter, kind: 'ask', text: FILL })}, or ask the person.` : 'ask the person.')
  if (refused === 'self') return [OWN_MODEL, mailStarter('the session that started you')]
  if (target.personStarted) return [`${target.label} is not below you; the person started it: only the person or the Assistant changes its model.`, 'ask the person.']
  return [`${target.label} is not below you: only the session that started it, the one above that, or the Assistant changes its model.`, mailStarter('its starter')]
}

export const LOCAL_PORTS_TEXTS: LocalPortsTexts = {
  notStopped: 'it could not be stopped.',
  notRunningHere: 'it is not running here.',
  callerGoneLower: 'this session is gone.',
  noSuchSession: (id) => `No such session: ${id}`,
}
