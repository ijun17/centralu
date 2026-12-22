import { z } from 'zod'
import { MailItem, MailOpened } from '../../entities/mail.js'

export const mailResults = {
  'mail.inbox': z.object({
    waiting: z.array(MailItem),
    feed: z.array(MailItem),
    older: z.boolean().default(false),
  }),
  'mail.read': MailOpened,
  'mail.peek': z.object({ mail: MailItem }),
  'mail.answer': z.object({ id: z.string() }),
  'mail.done': z.object({ ok: z.literal(true) }),
} as const
