import { MailNotAtRest } from './delivery.js'
import { mailLine } from './frame.js'
import { isHubSender } from './hub-sender.js'
import { takeInput } from './mail-accept.js'
import { mailSwitchRollbackText, rollbackCrossesMailSwitch } from './mail-switch.js'
import type { SessionMail } from './port.js'

export { MailAcross } from './across.js'
export { MailNotAtRest }
export { hostMail, mailReverse, mailSessionsOf } from './host-mail.js'
export { MAIL_ACCEPT_MS } from './mail-accept.js'
export { mailPeers } from './mail-peers.js'
export { MailPerson, personSessions } from './person.js'
export { REMINDER_MS } from './reminders.js'
export { BODY_CHARS, bodyRefusal, refuse } from './rules.js'
export { at, hostWorld } from './host-mail.test-helpers.js'
export { mailInput } from './mail-tool.test-helpers.js'
export { world } from './messages.test-helpers.js'
export { oldWake, type OldWakeItem } from './old-wake.test-helpers.js'

export const DELIVERY_STEPS: Pick<SessionMail, 'isHubSender' | 'takeInput' | 'mailLine' | 'MailNotAtRest'> = { isHubSender, takeInput, mailLine, MailNotAtRest }

export const MAIL_SWITCH: Pick<SessionMail, 'rollbackCrossesMailSwitch' | 'mailSwitchRollbackText'> = { rollbackCrossesMailSwitch, mailSwitchRollbackText }
