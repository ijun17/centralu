import { z } from 'zod'

export const AllowedProgram = z.object({
  id: z.string(),
  name: z.string(),
  created: z.number(),
  connected: z.boolean(),
})
export type AllowedProgram = z.infer<typeof AllowedProgram>
