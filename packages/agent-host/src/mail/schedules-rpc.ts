import type { RpcParams, Schedule, ScheduleAct } from '@cc/protocol'
import { MERGE, view } from '../links/routes.js'
import { requireService } from '../kernel/rpc-error.js'
import { declare, type Declaration } from '../rpc/declare.js'

export type SchedulesDoor = {
  list(): Schedule[]
  save(wanted: RpcParams<'schedules.save'>, hub: { id: string } | undefined): Schedule
  act(id: string, act: ScheduleAct): Promise<void>
}

export type SchedulesContext = {
  schedules?: SchedulesDoor
  hubs?: { on?(client: number): { id: string; name: string } | undefined }
}

const schedulesOf = ({ schedules }: SchedulesContext) => requireService(schedules, 'Schedules are unavailable on this host')

export const DECLARATIONS: readonly Declaration<SchedulesContext>[] = [
  declare('schedules.list', { rights: 'everyday', route: MERGE, handler: async (_p, c) => ({ schedules: schedulesOf(c).list() }) }),
  declare('schedules.save', {
    rights: 'window',
    route: view(['id', 'sessionId', 'projectId'], (r, q) => q.schedule(r)),
    handler: async (p, c, ctx) => schedulesOf(c).save(p, ctx && c.hubs?.on?.(ctx.client)),
  }),
  declare('schedules.act', {
    rights: 'window',
    route: view(['id']),
    handler: async ({ id, act }, c) => {
      await schedulesOf(c).act(id, act)
      return { ok: true as const }
    },
  }),
]
