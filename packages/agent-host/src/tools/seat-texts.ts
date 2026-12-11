import type { LocalPortsTexts } from '../sessions/port.js'
import type { MailSessionTexts } from '../mail/port.js'
import type { UpdatesAskedTexts } from '../updates/port.js'
import { questionWithdrawn } from '../kernel/tool-answers.js'
import { CALLER_GONE } from './project-texts.js'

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

/** Said to a session that names itself in `sessions model`, by the tool and by the port's own floor alike */
export const OWN_MODEL = 'A session does not change its own model or effort; ask the session that started you, or the person.'

export const LOCAL_PORTS_TEXTS: LocalPortsTexts = {
  notStopped: 'it could not be stopped.',
  notRunningHere: 'it is not running here.',
  callerGoneLower: 'this session is gone.',
  ownSettings: OWN_MODEL,
  noSuchSession: (id) => `No such session: ${id}`,
}
