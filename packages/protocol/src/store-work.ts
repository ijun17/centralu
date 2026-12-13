import { z } from 'zod'

export const StoreWork = z.object({
  doing: z.enum(['copy', 'update']),
  step: z.number().int(),
  bytes: z.number().nonnegative(),
  since: z.number(),
})
export type StoreWork = z.infer<typeof StoreWork>

export function storeWorkOf(raw: unknown): StoreWork | null {
  const r = StoreWork.safeParse(raw)
  return r.success ? r.data : null
}

export function storeWorkWords(work: Pick<StoreWork, 'doing'>, whose = 'its'): string {
  return work.doing === 'copy' ? `copying ${whose} data before an update` : `updating ${whose} data for the new version`
}
