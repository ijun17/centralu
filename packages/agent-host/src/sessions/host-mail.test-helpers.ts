/**
 * The host's mail over a whole host, wired the one way the assembly wires it (docs/plans/mailbox.md §16 M3a): `hostMail` on the sessions' own
 * answers, and `useMail` with its hooks. Plus readers of the message tables the session tests assert on.
 */
import type { Store } from '../dev-services/store.js'
import { MAIL_TEXTS } from '../tools/mail-texts.js'
import type { MailRow, RecipientRow } from '../dev-services/store/mailbox.js'
import { sessionAddress } from '../kernel/address.js'
import type { MailDeliveryOptions, HostMail, MailHooks } from '../mail/port.js'
import { hostMail, mailSessionsOf } from '../mail/mail.test-helpers.js'
import type { TestHost } from '../test-host.js'

export const MAIL_HOST = 'hub-aaaaaaaa'
/** A session's mail address on the test host */
export const addressOf = (sessionId: string): string => sessionAddress(MAIL_HOST, sessionId)

/**
 * The host's mail for `mgr` over `store`, its hooks in the sessions module, its delivery running, and
 * its timers run only when the test schedules them (`delivery.schedule`, default: never)
 */
export function wireHostMail(
  mgr: TestHost,
  store: Store,
  opts: { now?: () => number; delivery?: MailDeliveryOptions; hooks?: Partial<MailHooks>; hostId?: string } = {},
): HostMail {
  const m = hostMail(store, mailSessionsOf(mgr), {
    // Two linked hosts each have their own (`hubSelfId`), as main.ts gives it
    hostId: opts.hostId ?? MAIL_HOST,
    texts: MAIL_TEXTS,
    ...(opts.now ? { now: opts.now } : {}),
    delivery: { schedule: () => () => {}, ...opts.delivery },
  })
  mgr.mail.view.hooks.set({ ...m.hooks, ...opts.hooks })
  // Running, as after the host's ready line: a session's task is mail, which only a running delivery gives it
  m.delivery.start()
  return m
}

/** Readers of the message tables, for assertions */
export function mailReader(store: Store) {
  const box = store.mailbox
  return {
    row: (messageId: string, recipient: string): RecipientRow | undefined => box.messages.recipient(messageId, recipient),
    message: (id: string) => box.messages.message(id),
    /** Every row addressed to `recipient` with its message */
    to: (recipient: string): { message: MailRow; row: RecipientRow }[] =>
      box.messages.feedOf(recipient, { limit: 500 }).flatMap((m) => {
        const r = box.messages.recipient(m.id, recipient)
        return r ? [{ message: m, row: r }] : []
      }),
  }
}
