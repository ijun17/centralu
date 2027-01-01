import { oneLineText } from '@cc/protocol'
import type { SessionAppEntry, SessionAppTools } from '../adapters/contract/session-apps.js'
import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { toolRefusal } from './answer.js'
import type { ToolContext } from './context.js'
import { withOps } from './mail-tool.js'
import { ranElsewhere, scheduledText } from './schedule-texts.js'

export type CallArgs = { miniapp: string; tool: string; input?: Record<string, unknown> | undefined; at?: string | undefined; every?: string | undefined }

export async function scheduleCall(ctx: ToolContext, live: SessionAppTools, entry: SessionAppEntry, { tool, input, at, every }: CallArgs): Promise<ToolOutput> {
  const planned = await live.planned(entry.server, tool, input ?? {})
  if ('refused' in planned) return toolRefusal('scheduled', planned.refused)
  if (planned.elsewhere) return ranElsewhere(entry.name, 'another computer')
  return withOps(ctx, 'send', ({ schedules }) =>
    scheduledText(schedules.add(ctx.sessionId, { to: { miniapp: planned.ref, name: entry.title, tool, input }, text: oneLineText(`${entry.title}: ${planned.title}`, 200), needsReply: false, at, every }), ctx.sessionId),
  )
}
