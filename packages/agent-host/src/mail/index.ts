import { MailNotAtRest } from './delivery.js'
import { mailLine } from './frame.js'
import { takeInput } from './mail-accept.js'
import { MailSessionsView } from './mail-sessions.js'
import { mailSwitchRollbackText, rollbackCrossesMailSwitch } from './mail-switch.js'
import { mailHost } from './host-runtime.js'
import { bodyRefusal } from './rules.js'
import type { MailDeps, SessionMail } from './port.js'

export type {
  AppMail, HandedOverMessage, Handled, HostMail, LinkedMail, MailAcross, Mailbox, MailDeliveryOptions, MailDeps, MailHooks, MailInput, MailNotAtRest, MailPerson,
  MailPort, MailSessionsHost, MailSessionsView, MailSessionTexts, MailTexts, SessionMail, StopReason,
} from './port.js'
export { DECLARATIONS } from './rpc.js'

export function wire(deps: MailDeps): SessionMail {
  return {
    view: new MailSessionsView(deps.host),
    MailNotAtRest,
    takeInput,
    mailLine,
    bodyRefusal,
    rollbackCrossesMailSwitch,
    mailSwitchRollbackText,
    host: mailHost,
  }
}
