import { z } from 'zod'
import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import type { AgentSchedules, ScheduleTo } from '../mail/port.js'
import { toolRefusal } from './answer.js'
import type { ToolContext } from './context.js'
import { AT_FORMS, EVERY_FORMS, scheduledText, scheduleLine, unscheduledText } from './schedule-texts.js'
import { headingProject } from './sidebar-list.js'

export const SCHEDULE_HELP = 'With at or every it is sent then, in your name, until you end it or this session is archived; a repeat is skipped while the run before is unfinished.'
export const SCHEDULE_TARGETS = '; with at or every also "self" (a note to you) or "new" (a new session in your project for each run; text is its whole task)'

export const SCHEDULE_ARGS = {
  at: z.string().optional().describe(`send it once, then: ${AT_FORMS}`),
  every: z.string().optional().describe(`send it again and again: ${EVERY_FORMS}`),
  project: z.string().optional().describe('with to "new", for the Assistant only: the project, by its name or id'),
}

type SendArgs = { to: string; kind: 'ask' | 'note'; text: string; choices?: string[] | undefined; at?: string | undefined; every?: string | undefined; project?: string | undefined }
type Target = { to: ScheduleTo } | { refused: ToolOutput }

const word = (to: string) => to.trim().toLowerCase()

export const isScheduled = (a: SendArgs): boolean => a.at !== undefined || a.every !== undefined || word(a.to) === 'self' || word(a.to) === 'new'

async function newSessionIn(ctx: ToolContext, ref: string | undefined): Promise<Target> {
  if (!ref) return { to: { project: null } }
  if (ctx.role !== 'assistant') return { refused: toolRefusal('scheduled', 'a new session starts in your own project; only the Assistant names another.') }
  const named = headingProject((await ctx.sessions.directory.sidebar()).projects, ref)
  if (typeof named === 'string') return { refused: toolRefusal('scheduled', named) }
  return named.machine === null ? { to: { project: named.id } } : { refused: toolRefusal('scheduled', `${named.name} is on ${named.machine}, and a schedule runs on the computer of its project.`, 'ask a session there to schedule it.') }
}

export async function schedule(ctx: ToolContext, a: SendArgs, schedules: AgentSchedules, recipient: () => Target): Promise<string | ToolOutput> {
  const target: Target = word(a.to) === 'self' ? { to: 'self' } : word(a.to) === 'new' ? await newSessionIn(ctx, a.project) : recipient()
  if ('refused' in target) return target.refused
  return scheduledText(schedules.add(ctx.sessionId, { to: target.to, text: a.text, needsReply: a.kind === 'ask', choices: a.choices, at: a.at, every: a.every }), ctx.sessionId)
}

export const scheduledList = (schedules: AgentSchedules, me: string): string => schedules.list(me).map((s) => `- ${scheduleLine(s, me)}`).join('\n') || 'Nothing is scheduled.'

export const endSchedule = (schedules: AgentSchedules, me: string, id: string): string | null => (id.trim().startsWith('s_') ? unscheduledText(schedules.remove(me, id.trim())) : null)
