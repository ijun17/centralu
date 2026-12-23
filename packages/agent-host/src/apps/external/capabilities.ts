import { z } from 'zod'
import { TRANSCRIPT_TEMPLATE } from '../../addons/resources/index.js'

export const HOST_DATA = ['sessions.list', 'git.status'] as const
export type HostDataName = (typeof HOST_DATA)[number]
export const HOST_CAPABILITIES = [...HOST_DATA, 'sessions.transcript'] as const
export const HostCapability = z.enum(HOST_CAPABILITIES)
export type HostCapability = z.infer<typeof HostCapability>

export function isHostCapability(name: string): name is HostCapability {
  return HostCapability.safeParse(name).success
}

export const TRANSCRIPT_IS_A_RESOURCE = `host_data does not give "sessions.transcript" — read the resource ${TRANSCRIPT_TEMPLATE} instead`
