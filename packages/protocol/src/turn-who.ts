import { z } from 'zod'

/** What the event that ends a turn says of it, from the host that ran it */
export const TurnWho = z.object({
  /** An update cut this turn and Centralu continued it (#1966) */
  cut: z.literal(true).optional(),
  /** Centralu started it to compact (#1451); a window raises no "done" for it */
  compaction: z.literal(true).optional(),
})
export type TurnWho = z.infer<typeof TurnWho>
