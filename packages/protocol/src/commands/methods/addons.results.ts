import { z } from 'zod'

export const addonsResults = {
  'addons.setUsedIn': z.object({ ok: z.literal(true) }),
} as const
