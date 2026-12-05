import { z } from 'zod'

/** Params of the `mail` methods, parsed by the host (docs/protocol.md §3 "mailbox"). Results: ./mail.results.ts */
export const mailParams = {
  /** "Waiting on you" and every mail of the person's by time, the page before the mail `before` (design §8) */
  'mail.inbox': z.object({ before: z.string().optional() }),
  'mail.tasks': z.object({}),
  /** A mail with the one it answers and its replies; the person's own row of it is read */
  'mail.read': z.object({ id: z.string() }),
  /** The person's reply to a mail: words, or one of its choices by number (0: none of these, with words) */
  'mail.answer': z.object({ id: z.string(), text: z.string().min(1), choice: z.number().int().min(0).optional() }),
  /** Done on one mail: handled, its needs-reply mark down without a reply; its sender is told (design §5.4) */
  'mail.done': z.object({ id: z.string() }),
} as const
