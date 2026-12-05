import { z } from 'zod'
import { MailItem, MailOpened, MailTaskRow } from '../../entities/mail.js'
import { UnreachedMachine } from '../../machines.js'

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
  'mail.tasks': z.object({
    tasks: z.array(MailTaskRow).default([]),
    /** How many open tasks are listed when more are open than the host lists (the oldest left out); null when every open one is */
    capped: z.number().nullable().default(null),
    /** On a hub: the linked machines whose tasks could not be read just now */
    unreached: z.array(UnreachedMachine).default([]),
  }),
  'mail.read': MailOpened,
  'mail.answer': z.object({ id: z.string() }),
  'mail.done': z.object({ ok: z.literal(true) }),
} as const
