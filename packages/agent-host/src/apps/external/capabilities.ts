import { z } from 'zod'

export const HOST_CAPABILITIES = ['sessions.list', 'git.status'] as const
export const HostCapability = z.enum(HOST_CAPABILITIES)
export type HostCapability = z.infer<typeof HostCapability>

export function isHostCapability(name: string): name is HostCapability {
  return HostCapability.safeParse(name).success
}
