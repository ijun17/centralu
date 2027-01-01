import { z } from 'zod'
import { Schedule } from '../../entities/schedules.js'
import { UnreachedMachine } from '../../machines.js'

export const schedulesResults = {
  'schedules.list': z.object({ schedules: z.array(Schedule), unreached: z.array(UnreachedMachine).optional() }),
  'schedules.save': Schedule,
  'schedules.act': z.object({ ok: z.literal(true) }),
} as const
