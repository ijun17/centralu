import { z } from 'zod'

export const ScheduleParty = z.object({
  kind: z.string(),
  sessionId: z.string().nullable().default(null),
  projectId: z.string().nullable().default(null),
  name: z.string().nullable().default(null),
  appId: z.string().optional(),
  tool: z.string().optional(),
})
export type ScheduleParty = z.infer<typeof ScheduleParty>

export const ScheduleRun = z.object({
  at: z.number(),
  result: z.string(),
  sessionId: z.string().nullable().default(null),
  mailId: z.string().nullable().default(null),
  runId: z.string().optional(),
  why: z.string().optional(),
})
export type ScheduleRun = z.infer<typeof ScheduleRun>

export const ScheduleAct = z.enum(['run', 'pause', 'resume', 'delete'])
export type ScheduleAct = z.infer<typeof ScheduleAct>

export const Schedule = z.object({
  id: z.string(),
  text: z.string(),
  to: ScheduleParty,
  by: ScheduleParty,
  at: z.string().optional(),
  every: z.string().optional(),
  words: z.string(),
  zone: z.string(),
  next: z.number().nullable().default(null),
  paused: z.boolean().default(false),
  runs: z.array(ScheduleRun).default([]),
  can: z.array(z.string()).default([]),
  machine: z.string().nullable().default(null),
})
export type Schedule = z.infer<typeof Schedule>
