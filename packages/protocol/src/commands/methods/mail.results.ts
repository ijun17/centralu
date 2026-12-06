import { z } from 'zod'
import { MailItem, MailOpened } from '../../entities/mail.js'

/** Results of the `mail` methods, read through `parseRpcResult`. Params and what each method does: ./mail.params.ts */
export const mailResults = {
  'mail.inbox': z.object({
    /** Mail to the person that needs their reply, newest first */
    waiting: z.array(MailItem),
    /** Every mail to or from the person, newest first, one page */
    feed: z.array(MailItem),
    /** There is mail before the page's last: ask again with `before` */
    older: z.boolean().default(false),
  }),
  'mail.read': MailOpened,
  'mail.answer': z.object({ id: z.string() }),
  'mail.done': z.object({ ok: z.literal(true) }),
} as const
