import { z } from 'zod'

/**
 * What started a session's latest turn (#2816): `agentMail` when only mail from agents went into it, `person` for anything else (typed, mail
 * from the person, a turn agent mail started that the person's input joined). Read by the one Inbox rule (`inboxListing`)
 */
export const TurnBy = z.enum(['person', 'agentMail'])
export type TurnBy = z.infer<typeof TurnBy>

/** What the event that ends a turn says of it, from the host that ran it */
export const TurnWho = z.object({
  /** An update cut this turn and Centralu continued it (#1966) */
  cut: z.literal(true).optional(),
  /** Centralu started it to compact (#1451); a window raises no "done" for it */
  compaction: z.literal(true).optional(),
  /** What started it (#2816); absent from an older host, and a word this build does not know is none */
  by: TurnBy.optional().catch(undefined),
})
export type TurnWho = z.infer<typeof TurnWho>
