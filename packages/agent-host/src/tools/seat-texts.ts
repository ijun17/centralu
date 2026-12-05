import type { SeatTexts } from '../sessions/assistant-seat.js'
import type { LocalPortsTexts } from '../sessions/local-ports.js'
import type { MailSessionTexts } from '../sessions/mail-sessions.js'
import type { UpdatesAskedTexts } from '../sessions/updates-asked.js'
import { questionWithdrawn } from '../tool-answers.js'
import { NO_MACHINE_LINKED, noMachineCalled } from './centralu/words.js'
import { CALLER_GONE, nothingWas } from './project-texts.js'

/* What the Assistant's seat, the update commands, a task's mail and the session ports tell an agent, worded from the facts they pass */

export const SEAT_TEXTS: SeatTexts = {
  noMachineLinked: (nothing) => nothingWas(nothing, `${NO_MACHINE_LINKED}; leave machine out`),
  noMachineNamed: (named, nothing) => nothingWas(nothing, `${noMachineCalled(named)}, and leaving machine out means this computer`),
  ownSettings: 'The person changes its own settings',
  noSuchSession: (id) => `No such session: ${id}`,
  appMadeHere: 'an app is made in a project of this computer.',
}

export const UPDATES_ASKED_TEXTS: UpdatesAskedTexts = {
  updatesUnavailable: 'Update checks are unavailable',
  applyUnavailable: 'Applying updates is unavailable on this host',
  callerGone: CALLER_GONE,
  appAgentCannotApply: 'An agent an app started cannot apply Centralu updates.',
  safeCannotApply: "This session's preset is safe, which cannot relaunch Centralu. Tell the person the update is ready to apply from the update line; do not ask again unless they tell you to.",
  applyAnswer: (decision) =>
    decision === 'deny' ? 'The person did not allow this session to apply the Centralu update. Do not ask again unless they tell you to.' : questionWithdrawn('nothing was relaunched'),
  busyWhileAsked: 'Something started running while the windows were asked, so nothing was relaunched. Call again to be asked.',
}

export const MAIL_SESSION_TEXTS: MailSessionTexts = {
  takesNoMail: (session) => `"${session}" takes no mail on this host.`,
  mailNotSent: (session, error) => `Could not send it to "${session}": ${error}`,
}

export const LOCAL_PORTS_TEXTS: LocalPortsTexts = {
  notStopped: 'it could not be stopped.',
  notRunningHere: 'it is not running here.',
  callerGoneLower: 'this session is gone.',
}
