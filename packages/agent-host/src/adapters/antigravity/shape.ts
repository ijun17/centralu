import { z } from 'zod'
import type { Os } from '../../os/port.js'
import { asObj, filled, jsonObject } from '../../kernel/json-value.js'
import type { AcpQuestions, LimitSaid } from '../acp/profile.js'
import { blockText, type ToolCallFields } from '../acp/wire.js'
import { CENTRALU_MCP_NAME } from '../contract/tool-contract.js'
import type { McpCall } from '../tool-titles.js'

const OWN_TOOL = new RegExp(`^mcp_${CENTRALU_MCP_NAME}_([a-z_]+)$`)

const otherServersCall = (input: Record<string, unknown>) => {
  const server = filled(input.ServerName)
  const tool = filled(input.ToolName)
  return server && tool ? { server, tool, args: jsonObject(input.Arguments) } : null
}

export function readAgyCall(call: ToolCallFields): Partial<ToolCallFields> {
  const out: Partial<ToolCallFields> = {}
  if (call.rawInput !== undefined) {
    const input = jsonObject(call.rawInput)
    const named = { command: filled(input.CommandLine), cwd: filled(input.Cwd), file_path: filled(input.Path), content: filled(input.Content) }
    out.rawInput = { ...input, ...Object.fromEntries(Object.entries(named).filter(([, v]) => v)) }
    if (otherServersCall(input)) out.kind = 'other'
    if (call.name === 'invoke_subagent') Object.assign(out, { kind: 'agent', title: filled(input.Role) ?? call.title })
  }
  const { exit_code: exitCode, ...output } = asObj(call.rawOutput)
  if (exitCode !== undefined) out.rawOutput = { ...output, exitCode }
  return out
}

export function agyMcpCall(call: ToolCallFields): McpCall | null {
  const input = jsonObject(call.rawInput)
  const own = OWN_TOOL.exec(filled(call.name) ?? '')?.[1]
  return own ? { server: CENTRALU_MCP_NAME, tool: own, args: input } : otherServersCall(input)
}

export const agyChildPrompt = (call: ToolCallFields): unknown => (call.kind === 'agent' ? asObj(call.rawInput).Prompt : null)

export const agyChildOfStep = (call: ToolCallFields): string | null => /^([^:]+):/.exec(call.toolCallId)?.[1] ?? null

const LIMITS: LimitSaid[] = [
  { words: 'You have exhausted your quota on this model.', limit: { reason: 'usage_limit' } },
  { words: 'Your AI credits balance is too low to continue.', limit: { reason: 'usage_limit', credits: true } },
]

export const agyLimit = (text: string): LimitSaid | null => LIMITS.find((l) => text === `\n⚠ ${l.words}\n`) ?? null

const KEPT_PICTURE = /^\[Resource offloaded to (file:\/\/\/(?!\/).+\/\.system_generated\/steps\/\d+\/media_\d+\.\w+)\]$/gm

export function agyPictures(call: ToolCallFields, paths: Pick<Os['paths'], 'fromFileUrl'>): string[] {
  const kept = [...(call.content ?? []).map((c) => blockText(c.content)).join('\n').matchAll(KEPT_PICTURE)]
  return kept.flatMap(([, url]) => {
    try {
      return url ? [paths.fromFileUrl(url)] : []
    } catch {
      return []
    }
  })
}

const Choices = z.array(z.object({ const: z.string(), title: z.string() })).min(1)
const Asked = z.object({
  toolCallId: z.string(),
  requestedSchema: z.object({ properties: z.record(z.string(), z.object({ title: z.string(), oneOf: Choices.optional(), items: z.object({ anyOf: Choices }).optional() })) }),
})

export function agyQuestions(method: string, params: unknown): AcpQuestions | null {
  const asked = method === 'elicitation/create' ? Asked.safeParse(params).data : null
  if (!asked) return null
  const fields = Object.entries(asked.requestedSchema.properties).flatMap(([id, { title, oneOf, items }]) => {
    const choices = items?.anyOf ?? oneOf
    return choices ? [{ id, title, choices, many: items !== undefined }] : []
  })
  if (!fields.length) return null
  return {
    callId: asked.toolCallId,
    questions: fields.map((f) => ({ question: f.title, header: '', multiSelect: f.many, options: f.choices.map((c) => ({ label: c.title, description: '' })) })),
    reply(given) {
      if (!given) return { action: 'cancel' }
      const content = fields.flatMap((f, i): [string, unknown][] => {
        const answers = given[i]?.answers ?? []
        const picked = f.choices.filter((c) => answers.includes(c.title)).map((c) => c.const)
        const typed = answers.filter((a) => !f.choices.some((c) => c.title === a)).join('\n')
        return [...(picked.length ? [[f.id, f.many ? picked : picked[0]] as [string, unknown]] : []), ...(typed ? [[`${f.id}_other`, typed] as [string, unknown]] : [])]
      })
      return { action: 'accept', content: Object.fromEntries(content) }
    },
  }
}
