import { z } from 'zod'
import { ScheduleAct } from '../../entities/schedules.js'

export const schedulesParams = {
  'schedules.list': z.object({}),
  'schedules.save': z.object({
    id: z.string().optional(),
    text: z.string().min(1),
    sessionId: z.string().optional(),
    projectId: z.string().optional(),
    appId: z.string().optional(),
    tool: z.string().optional(),
    at: z.string().optional(),
    every: z.string().optional(),
  }),
  'schedules.act': z.object({ id: z.string(), act: ScheduleAct }),
} as const
