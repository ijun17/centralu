import { z } from 'zod'

export const OwnAgent = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,24}-[0-9a-f]{8}$/),
  name: z.string().trim().min(1).max(60),
  command: z.string().trim().min(1).max(2000).regex(/^[^\r\n]*$/, 'A command is one line'),
})
export type OwnAgent = z.infer<typeof OwnAgent>

export const ListedOwnAgent = OwnAgent.extend({ missing: z.string().nullable() })
export type ListedOwnAgent = z.infer<typeof ListedOwnAgent>

export const AGENT_CHECK_SAYS = { works: 'works', none: 'has none', failed: 'does not work' } as const

export const AgentCheckStep = z.object({
  what: z.string(),
  how: z.enum(['works', 'none', 'failed']),
  said: z.string().optional(),
})
export type AgentCheckStep = z.infer<typeof AgentCheckStep>
