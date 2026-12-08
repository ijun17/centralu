import { MailNotAtRest } from './delivery.js'
import { mailLine } from './frame.js'
import { isHubSender } from './hub-sender.js'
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

/** The mail, built once for the host (docs/architecture.md §2) */
export function wire(deps: MailDeps): SessionMail {
  return {
    view: new MailSessionsView(deps.host),
    MailNotAtRest,
    takeInput,
    mailLine,
    isHubSender,
    bodyRefusal,
    rollbackCrossesMailSwitch,
    mailSwitchRollbackText,
    host: mailHost,
  }
}
