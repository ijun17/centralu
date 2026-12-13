import type { Store } from '../dev-services/store.js'
import { MAIL_TEXTS } from '../tools/mail-texts.js'
import type { MailRow, RecipientRow } from '../dev-services/store/mailbox.js'
import { sessionAddress } from '../kernel/address.js'
import type { MailDeliveryOptions, HostMail, MailHooks } from '../mail/port.js'
import { hostMail, mailSessionsOf } from '../mail/mail.test-helpers.js'
import type { TestHost } from '../test-host.js'

export const MAIL_HOST = 'hub-aaaaaaaa'
export const addressOf = (sessionId: string): string => sessionAddress(MAIL_HOST, sessionId)

export function wireHostMail(
  mgr: TestHost,
  store: Store,
  opts: { now?: () => number; delivery?: MailDeliveryOptions; hooks?: Partial<MailHooks>; hostId?: string } = {},
): HostMail {
  const m = hostMail(store, mailSessionsOf(mgr), {
    hostId: opts.hostId ?? MAIL_HOST,
    texts: MAIL_TEXTS,
    ...(opts.now ? { now: opts.now } : {}),
    delivery: { schedule: () => () => {}, ...opts.delivery },
  })
  mgr.mail.view.hooks.set({ ...m.hooks, ...opts.hooks })
  m.delivery.start()
  return m
}

export function mailReader(store: Store) {
  const box = store.mailbox
  return {
    row: (messageId: string, recipient: string): RecipientRow | undefined => box.messages.recipient(messageId, recipient),
    message: (id: string) => box.messages.message(id),
    to: (recipient: string): { message: MailRow; row: RecipientRow }[] =>
      box.messages.feedOf(recipient, { limit: 500 }).flatMap((m) => {
        const r = box.messages.recipient(m.id, recipient)
        return r ? [{ message: m, row: r }] : []
      }),
  }
}
