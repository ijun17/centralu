import { z } from 'zod'
import { nextOf, repeatOf } from './schedule-times.js'
import type { ScheduleTo } from './port.js'
import type { ListSettings } from './untold.js'

const RUNS_KEPT = 5

const Run = z.object({ at: z.number(), result: z.string(), sessionId: z.string().nullable(), mailId: z.string().nullable(), runId: z.string().optional(), why: z.string().optional() })
const ScheduledCall = z.object({ miniapp: z.object({ projectId: z.string().nullable(), appId: z.string() }), name: z.string(), tool: z.string(), input: z.record(z.string(), z.unknown()).optional() })
const Kept = z.object({
  id: z.string(),
  text: z.string(),
  to: z.union([z.enum(['person', 'assistant', 'parent', 'self']), z.object({ sessionId: z.string() }), z.object({ shownId: z.string() }), z.object({ project: z.string().nullable() }), ScheduledCall]),
  needsReply: z.boolean(),
  choices: z.array(z.string()).optional(),
  by: z.string(),
  at: z.number().optional(),
  every: z.string().optional(),
  since: z.number(),
  paused: z.boolean().optional(),
  runs: z.array(Run),
})
export type Run = z.infer<typeof Run>
export type Kept = z.infer<typeof Kept>
export type ScheduledCall = z.infer<typeof ScheduledCall>
export type When = { at: number; every?: undefined } | { at?: undefined; every: string }

export function dueAt(s: Kept): number | null {
  if (s.paused) return null
  if (s.at !== undefined) return s.runs.some((r) => r.at >= s.since) ? null : s.at
  const repeat = repeatOf(s.every ?? '')
  return repeat && nextOf(repeat, s.since)
}

export const lastSent = (s: Kept): Run | undefined => s.runs.find((r) => r.result === 'sent')
export const begun = (r: Run): boolean => r.sessionId !== null || r.mailId !== null || r.runId !== undefined
export const startsNew = (to: ScheduleTo): to is { project: string | null } => typeof to === 'object' && 'project' in to
export const callsApp = (to: ScheduleTo): to is ScheduledCall => typeof to === 'object' && 'miniapp' in to

export class ScheduleList {
  private readonly stored

  constructor(settings: ListSettings, private readonly changed: () => void) {
    this.stored = settings.list<Kept>('schedules', (x) => Kept.safeParse(x).success)
  }

  all(): Kept[] {
    return this.stored.read()
  }

  find(id: string): Kept | undefined {
    return this.all().find((s) => s.id === id)
  }

  put(s: Kept): Kept {
    const all = this.all()
    this.write(all.some((x) => x.id === s.id) ? all.map((x) => (x.id === s.id ? s : x)) : [...all, s])
    return s
  }

  keep(stays: (s: Kept) => boolean): void {
    const all = this.all()
    const left = all.filter(stays)
    if (left.length < all.length) this.write(left)
  }

  remove(id: string): void {
    this.keep((s) => s.id !== id)
  }

  note(id: string, run: Run): void {
    const s = this.find(id)
    if (!s) return
    if (s.at !== undefined) return (dueAt(s) ?? Infinity) <= run.at || begun(run) ? this.remove(id) : void this.put({ ...s, runs: run.result === 'sent' ? [run] : [] })
    const [newest, ...older] = s.runs.filter((r) => r.at !== run.at)
    const kept = !newest ? [] : newest.result === run.result && run.result !== 'sent' ? older : [newest, ...older]
    const runs = [run, ...kept]
    const last = runs.find((r) => r.result === 'sent')
    this.put({ ...s, since: Math.max(s.since, run.at), runs: runs.filter((r, i) => i < RUNS_KEPT || r === last) })
  }

  private write(all: readonly Kept[]): void {
    this.stored.write(all)
    this.changed()
  }
}
