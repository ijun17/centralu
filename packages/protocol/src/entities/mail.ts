import { z } from 'zod'

// The mailbox as the Inbox reads it: the host owns every field; states are plain strings a newer host may add (docs/protocol.md §4)

/** Centralu's name for the party, never a name the party gave itself */
export const MailParty = z.object({
  /** `session:<host>/<id>`, `app:<host>/<project>/<app>`, `person` or `centralu` */
  address: z.string(),
  kind: z.string(),
  sessionId: z.string().nullable().default(null),
  /** The session's or app's name; null when it is gone or is the person */
  name: z.string().nullable().default(null),
  state: z.string().nullable().default(null),
})
export type MailParty = z.infer<typeof MailParty>

/** The answers a mail offers to pick from by number (design §5.2), as many as the sender gave */
export const MailChoices = z.array(z.string()).min(1)
export type MailChoices = z.infer<typeof MailChoices>

/** The mailbox's refusals of a choice (W21), one sentence for the agent's tool and the window; the tool lists the choices after the first */
export const offersChoices = (mailId: string): string => `${mailId} offers choices, so give choice as one of their numbers`
export const offersNoChoices = (mailId: string): string => `${mailId} offers no choices; answer in text.`

/** One mail as the person's Inbox reads it (design §8): unread, needs a reply and answered are marks of the mail itself */
export const MailItem = z.object({
  id: z.string(),
  sender: MailParty,
  to: MailParty,
  body: z.string(),
  choices: MailChoices.optional().catch(undefined),
  replyTo: z.string().nullable().default(null),
  /** On an answer to an ask with choices: the one it picked; an answer in words has none (an older stored answer may hold `n` 0, "None of these") */
  choice: z.object({ n: z.number(), text: z.string() }).nullable().catch(null).default(null),
  createdAt: z.number(),
  /** Sent to the person, who has not read it */
  unread: z.boolean().default(false),
  /** Its needs-reply mark is up: the one it was sent to has neither replied nor marked it handled */
  needsReply: z.boolean().default(false),
  answered: z.boolean().default(false),
  /** The first mail of its reply chain (#2817); absent from an older host, where a mail is its own chain (`chainRoot`) */
  rootId: z.string().optional(),
  /** How many mails its reply chain holds, itself included */
  chainSize: z.number().default(1),
})
export type MailItem = z.infer<typeof MailItem>

/**
 * A mail opened (`mail.read`): the mail it answers and its replies, oldest first, read through reply links when asked (design §8, as an agent's
 * read), and its whole reply chain first to last (#2817); an older host sends no chain, and the window shows the mail and its replies
 */
export const MailOpened = z.object({
  mail: MailItem,
  answers: MailItem.nullable().default(null),
  replies: z.array(MailItem).default([]),
  chain: z.array(MailItem).default([]),
})
export type MailOpened = z.infer<typeof MailOpened>

/** The chain a mail is in: its root, or the mail itself for an older host's, which says no root */
export const chainRoot = (m: Pick<MailItem, 'id' | 'rootId'>): string => m.rootId ?? m.id
