import { z } from 'zod'

export const HostRequest = z.object({
  requestId: z.string().min(1).max(100),
  method: z.string().max(200),
  question: z.string().max(20_000),
  client: z.string().max(200).nullable(),
  session: z.string().max(200).nullable().catch(null).default(null),
  createdAt: z.number(),
  expiresAt: z.number(),
})
export type HostRequest = z.infer<typeof HostRequest>

export const HostRequestOutcome = z.enum(['allowed', 'denied', 'withdrawn', 'expired']).catch('withdrawn')
export type HostRequestOutcome = z.infer<typeof HostRequestOutcome>

export const SHOWS_HOST_REQUESTS = 'host_requests'

export const DevTab = z.object({
  id: z.string(),
  origin: z.string(),
  grantedAt: z.number(),
  expiresAt: z.number(),
})
export type DevTab = z.infer<typeof DevTab>
