import { z } from 'zod'

export const MailParty = z.object({
  address: z.string(),
  kind: z.string(),
  sessionId: z.string().nullable().default(null),
  name: z.string().nullable().default(null),
  state: z.string().nullable().default(null),
})
export type MailParty = z.infer<typeof MailParty>

export const MailChoices = z.array(z.string()).min(1)
export type MailChoices = z.infer<typeof MailChoices>

export const offersChoices = (mailId: string): string => `${mailId} offers choices, so give choice as one of their numbers`
export const offersNoChoices = (mailId: string): string => `${mailId} offers no choices; answer in text.`

export const MailItem = z.object({
  id: z.string(),
  sender: MailParty,
  to: MailParty,
  body: z.string(),
  choices: MailChoices.optional().catch(undefined),
  replyTo: z.string().nullable().default(null),
  choice: z.object({ n: z.number(), text: z.string() }).nullable().catch(null).default(null),
  createdAt: z.number(),
  unread: z.boolean().default(false),
  needsReply: z.boolean().default(false),
  answered: z.boolean().default(false),
  rootId: z.string().optional(),
  chainSize: z.number().default(1),
  kind: z.enum(['ask', 'answer', 'note']).optional().catch(undefined),
})
export type MailItem = z.infer<typeof MailItem>

export const MailOpened = z.object({
  mail: MailItem,
  answers: MailItem.nullable().default(null),
  replies: z.array(MailItem).default([]),
  chain: z.array(MailItem).default([]),
})
export type MailOpened = z.infer<typeof MailOpened>

export const chainRoot = (m: Pick<MailItem, 'id' | 'rootId'>): string => m.rootId ?? m.id
