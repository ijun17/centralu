import { z } from 'zod'
import { asObj, jsonObject } from '../../kernel/json-value.js'
import { isAcpToolKind } from '../acp/normalize.js'
import { RpcError } from '../acp/connection.js'
import type { OpenedSession, ReadUpdate, ToolCallFields } from '../acp/wire.js'
import { RATE_LIMITED } from '../overloaded.js'
import { tokenCount } from '../token-usage.js'
import { usageLimit } from '../usage-limit.js'
import type { AcpQuestions, AgentTurn, ModelAnswer, Steer, TurnFailure } from '../acp/profile.js'
import type { McpCall } from '../tool-titles.js'
import { CENTRALU_MCP_NAME } from '../contract/tool-contract.js'
import { centraluToolOfName, Question } from '@cc/protocol'

const GrokTool = z.looseObject({ _meta: z.looseObject({ 'x.ai/tool': z.looseObject({ kind: z.string(), name: z.string().optional(), namespace: z.string().optional() }) }) })
const McpAnswer = z.looseObject({ output: z.union([z.looseObject({ OkayOutput: z.string() }), z.looseObject({ Error: z.string() })]) })

export function readGrokCall(call: ToolCallFields): Partial<ToolCallFields> {
  const out: Partial<ToolCallFields> = {}
  if (!call.status && call.content?.some((c) => c.type === 'content')) out.content = call.content.filter((c) => c.type !== 'content')
  const own = GrokTool.safeParse(call)
  const kind = own.success ? (own.data._meta['x.ai/tool'].kind === 'write' ? 'edit' : own.data._meta['x.ai/tool'].kind) : null
  if (!call.kind && kind && isAcpToolKind(kind)) out.kind = kind
  const input = asObj(call.rawInput)
  if (own.success && own.data._meta['x.ai/tool'].name === 'spawn_subagent') {
    out.kind = 'agent'
    if (typeof input.description === 'string') out.title = input.description
  }
  const file = typeof input.file_path === 'string' ? input.file_path : typeof input.target_file === 'string' ? input.target_file : null
  if (!call.locations?.length && file) out.locations = [{ path: file }]
  const output = asObj(call.rawOutput)
  if (typeof output.exit_code === 'number') out.rawOutput = { ...output, exitCode: output.exit_code }
  const answer = McpAnswer.safeParse(call.rawOutput)
  if (answer.success) out.rawOutput = { ...output, output: 'OkayOutput' in answer.data.output ? answer.data.output.OkayOutput : answer.data.output.Error }
  return out
}

export const grokChildPrompt = (call: ToolCallFields): unknown => (call.kind === 'agent' ? asObj(call.rawInput).prompt : null)

const UseTool = z.looseObject({ variant: z.string().optional(), tool_name: z.string(), tool_input: z.unknown().optional() })

export function grokMcpCall(call: ToolCallFields): McpCall | null {
  const own = GrokTool.safeParse(call)
  const tool = own.success ? own.data._meta['x.ai/tool'] : null
  if (tool?.name !== 'use_tool' || tool.namespace !== 'grok_build') return null
  const used = UseTool.safeParse(call.rawInput)
  const name = used.success ? centraluToolOfName(`mcp__${used.data.tool_name}`) : null
  if (!used.success || !name) return null
  return { server: CENTRALU_MCP_NAME, tool: name, args: jsonObject(used.data.tool_input) }
}

const ListPartial = z.looseObject({ _meta: z.looseObject({ 'x.ai/partial': z.looseObject({ conversations: z.boolean() }) }) })

export function grokListPartial(page: unknown): boolean {
  const read = ListPartial.safeParse(page)
  return read.success && read.data._meta['x.ai/partial'].conversations
}

const GROK_RATE_LIMITED = -32003

export function grokFailure(err: RpcError): TurnFailure | null {
  const paid = asObj(err.data).http_status === 402
  if (err.code !== GROK_RATE_LIMITED && !paid) return null
  const free = `${err.message} ${JSON.stringify(err.data ?? '')}`.includes('subscription:free-usage-exhausted')
  return paid || free ? usageLimit(err.message, paid) : { reason: RATE_LIMITED }
}

export const GROK_ACCEPTED_REQUESTS = { '_x.ai/exit_plan_mode': { outcome: 'approved' } }

export const GROK_OWN_REQUESTS = {
  '_x.ai/ask_user_question': 'asked a question',
  '_x.ai/mcp/elicit': 'asked for input for an MCP server',
}

const Asked = z.object({
  toolCallId: z.string(),
  questions: z.array(Question.extend({ multiSelect: z.boolean().nullish().transform((many) => many === true) })).refine((asked) => asked.length > 0 && new Set(asked.map((q) => q.question)).size === asked.length),
})
const Resolved = z.object({ update: z.object({ sessionUpdate: z.literal('interaction_resolved'), tool_call_id: z.string() }) })

export function grokQuestions(method: string, params: unknown): AcpQuestions | null {
  const asked = method === '_x.ai/ask_user_question' ? Asked.safeParse(params).data : null
  if (!asked) return null
  const { toolCallId: callId, questions } = asked
  return {
    callId,
    questions,
    reply(given) {
      if (!given) return { outcome: 'cancelled' }
      const read = given.map(({ question, answers }) => {
        const offered = questions.find((q) => q.question === question)?.options.map((o) => o.label) ?? []
        const labels = answers.filter((a) => offered.includes(a))
        return { question, labels: labels.length ? labels : ['Other'], notes: answers.filter((a) => !offered.includes(a)).join('\n') }
      })
      return {
        outcome: 'accepted',
        answers: Object.fromEntries(read.map((a) => [a.question, a.labels])),
        annotations: Object.fromEntries(read.filter((a) => a.notes).map((a) => [a.question, { notes: a.notes }])),
      }
    },
  }
}

export function grokWithdrawnCall(method: string, params: unknown): string | null {
  return method === '_x.ai/session_notification' ? (Resolved.safeParse(params).data?.update.tool_call_id ?? null) : null
}

const Completed = z.object({ sessionUpdate: z.literal('turn_completed'), prompt_id: z.string(), stop_reason: z.string().catch('end_turn'), error: z.object({ code: z.number(), message: z.string(), data: z.unknown().optional() }).nullish().catch(null) })
const Runs = z.object({ sessionId: z.string(), runningPromptId: z.string().nullish(), update: Completed.optional() })

export function grokTurn(method: string, params: unknown): AgentTurn | null {
  const read = method === '_x.ai/queue/changed' || method === '_x.ai/session_notification' ? Runs.safeParse(params).data : null
  if (!read) return null
  const { sessionId: conversation, runningPromptId, update } = read
  if (!update) return { conversation, runs: runningPromptId ?? null }
  const { prompt_id: ended, stop_reason: stopReason, error } = update
  return { conversation, runs: null, ended, how: error ? new RpcError(error.code, error.message, error.data) : { stopReason, usage: undefined } }
}

const COMPACTION: Readonly<Record<string, string>> = { auto_compact_started: 'in_progress', auto_compact_completed: 'completed', auto_compact_failed: 'failed', auto_compact_cancelled: 'cancelled' }
const OwnUpdate = z.object({ sessionId: z.string(), update: z.object({ sessionUpdate: z.string(), usage: z.unknown().optional(), error: z.string().optional().catch(undefined) }) })

export function grokUpdate(params: unknown): ModelAnswer | ReadUpdate {
  const read = OwnUpdate.safeParse(params).data
  if (!read) return null
  const { sessionId, update } = read
  const status = COMPACTION[update.sessionUpdate]
  if (status) return { sessionId, update: { sessionUpdate: 'compaction_update', compactionId: '', status, summary: undefined, error: update.error } }
  const u = asObj(update.usage)
  const tokens = { inputTokens: tokenCount(u.input_tokens), outputTokens: tokenCount(u.output_tokens), cacheReadTokens: tokenCount(u.cache_read_input_tokens), cacheCreationTokens: tokenCount(u.cache_creation_input_tokens) }
  return update.sessionUpdate === 'response_completed' ? { sessionId, tokens } : null
}

const Offered = z.object({ models: z.object({ availableModels: z.array(z.object({ modelId: z.string().catch(''), _meta: z.object({ totalContextTokens: z.number() }).catch({ totalContextTokens: 0 }) })) }) })

export const grokWindows = (opened: OpenedSession): ReadonlyMap<string, number> =>
  new Map(Offered.safeParse(opened).data?.models.availableModels.map((m) => [m.modelId, m._meta.totalContextTokens]))

const Interjected = z.object({ interjectionId: z.string() })

export const GROK_STEER: Steer = {
  meta: (promptId) => ({ promptId }),
  read: (method, params) => (method === '_x.ai/session/interjection' ? (Interjected.safeParse(params).data?.interjectionId ?? null) : null),
  takeBack: (sessionId, id) => ['_x.ai/queue/remove', { sessionId, id, expectedVersion: 0 }],
}

export const GROK_STOP = { cancelTrigger: 'stop' }

export const GROK_OWN_NOTIFICATIONS: readonly string[] = [
  '_x.ai/announcements/update',
  '_x.ai/mcp/init_progress',
  '_x.ai/mcp/server_status',
  '_x.ai/mcp/servers_updated',
  '_x.ai/mcp_initialized',
  '_x.ai/models/update',
  '_x.ai/queue/changed',
  '_x.ai/session/interjection',
  '_x.ai/session/prompt_complete',
  '_x.ai/session/setup',
  '_x.ai/session/update',
  '_x.ai/session_notification',
  '_x.ai/sessions/changed',
  '_x.ai/settings/update',
  '_x.ai/task_backgrounded',
  '_x.ai/task_completed',
]
