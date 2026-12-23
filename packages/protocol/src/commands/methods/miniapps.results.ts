import { z } from 'zod'

export const miniappsResults = {
  'miniapps.setUsedIn': z.object({ ok: z.literal(true) }),
} as const
