import { z } from 'zod'

export const TurnBy = z.enum(['person', 'agentMail'])
export type TurnBy = z.infer<typeof TurnBy>

export const TurnWho = z.object({
  cut: z.literal(true).optional(),
  compaction: z.literal(true).optional(),
  by: TurnBy.optional().catch(undefined),
})
export type TurnWho = z.infer<typeof TurnWho>
