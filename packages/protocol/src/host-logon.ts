import { z } from 'zod'

export const HostLogon = z.enum(['interactive', 'network', 'batch', 'service'])
export type HostLogon = z.infer<typeof HostLogon>

export const HostHandover = z.object({ state: z.enum(['waiting', 'gave_up']), since: z.number() })
export type HostHandover = z.infer<typeof HostHandover>
