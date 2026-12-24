import type { SDKPartialAssistantMessage } from '@anthropic-ai/claude-agent-sdk'
import type { NormalizedEvent } from '@cc/protocol'
import { asObj } from '../../kernel/json-value.js'
import { inlineImageEvent, undrawnImageEvent } from '../images.js'
import { todoWritePlan } from '../plan.js'
import { tokenCount } from '../token-usage.js'
import { toolResultEvent } from '../tool-result.js'
import { messageBlocks, str, type AssistantBody, type UsageRead, type UserRead } from './json.js'
import type { ProgressNotes } from './progress-notes.js'
import { agentReport, agentStats, resultOutput, toolSummary } from './tool-summary.js'

export type AssistantStreamed = { textStreamed?: boolean; reasoningStreamed?: boolean; notes?: ProgressNotes }

export function backgroundLaunch(m: UserRead): string | null {
  const r = asObj(m.tool_use_result)
  if (str(r.status) !== 'async_launched' || !str(r.agentId)) return null
  const blocks = messageBlocks(m.message).filter((b) => b.type === 'tool_result')
  return blocks.length === 1 ? str(blocks[0]?.tool_use_id) || null : null
}

export function streamEventEvents(m: Pick<SDKPartialAssistantMessage, 'event'>, sessionId: string, opts?: { thoughtIsNote?: boolean }): NormalizedEvent[] {
  const out: NormalizedEvent[] = []
  const e = m.event
  if (e?.type === 'content_block_delta') {
    const d = e.delta
    if (d?.type === 'text_delta') {
      out.push({ type: 'message_delta', sessionId, role: 'assistant', text: str(d.text) })
    }
    if (d?.type === 'thinking_delta') {
      const text = str(d.thinking)
      const estTokens = 'estimated_tokens' in d && typeof d.estimated_tokens === 'number' ? d.estimated_tokens : undefined
      if (text && opts?.thoughtIsNote) out.push({ type: 'message_delta', sessionId, role: 'assistant', text })
      else if (text || estTokens) {
        out.push({ type: 'reasoning_delta', sessionId, ...(text ? { text } : {}), ...(estTokens ? { estTokens } : {}) })
      }
    }
  }
  return out
}

export function assistantEvents(m: { readonly message?: AssistantBody }, sessionId: string, opts?: AssistantStreamed): NormalizedEvent[] {
  const out: NormalizedEvent[] = []
  const content = opts?.notes?.read(m.message) ?? messageBlocks(m.message)
  if (!opts?.reasoningStreamed) {
    const thinking = content
      .filter((b) => b.type === 'thinking')
      .map((b) => str(b.thinking))
      .join('')
    if (thinking) out.push({ type: 'reasoning_delta', sessionId, text: thinking })
  }
  if (!opts?.textStreamed) {
    const text = content
      .filter((b) => b.type === 'text')
      .map((b) => str(b.text))
      .join('')
    if (text) out.push({ type: 'message_delta', sessionId, role: 'assistant', text })
  }
  for (const block of content) {
    if (block.type === 'tool_use') {
      const name = str(block.name)
      const input = asObj(block.input)
      out.push({
        type: 'tool_call',
        sessionId,
        callId: str(block.id),
        summary: toolSummary(name, input),
        ...(block.input !== undefined ? { input: block.input } : {}),
      })
      out.push(...todoWritePlan(sessionId, name, block.input))
    }
  }
  const usage = m.message?.usage
  if (usage) {
    out.push({
      type: 'usage_update',
      sessionId,
      tokens: { ...requestInputTokens(usage), outputTokens: tokenCount(usage.output_tokens) },
    })
  }
  return out
}

export function requestInputTokens(usage: UsageRead): { inputTokens: number; cacheReadTokens: number; cacheCreationTokens: number } {
  return {
    inputTokens: tokenCount(usage.input_tokens),
    cacheReadTokens: tokenCount(usage.cache_read_input_tokens),
    cacheCreationTokens: tokenCount(usage.cache_creation_input_tokens),
  }
}

export function userEvents(m: UserRead, sessionId: string): NormalizedEvent[] {
  const out: NormalizedEvent[] = []
  const content = messageBlocks(m.message)
  const launched = backgroundLaunch(m)
  if (launched) return [{ type: 'tool_output_delta', sessionId, callId: launched, text: 'Running in the background\n' }]
  const agent = asObj(m.tool_use_result)
  const agentDone =
    str(agent.status) === 'completed' && str(agent.agentId) && Array.isArray(agent.content) &&
    content.filter((b) => b.type === 'tool_result').length === 1
      ? agentReport(
          agent.content.map((b: unknown) => str(asObj(b).text)).join('\n'),
          agentStats(agent.totalToolUseCount, agent.totalDurationMs),
        )
      : null
  for (const block of content) {
    if (block.type === 'tool_result') {
      const c = block.content
      out.push(toolResultEvent(sessionId, str(block.tool_use_id), block.is_error !== true, agentDone ?? resultOutput(c)))
      if (Array.isArray(c)) {
        for (const item of c) {
          const part = asObj(item)
          if (str(part.type) !== 'image') continue
          const source = asObj(part.source)
          if (str(source.type) !== 'base64' || !str(source.data)) {
            out.push(undrawnImageEvent(sessionId, `Cannot display an image of this format yet (source: ${str(source.type) || 'none'})`))
            continue
          }
          out.push(inlineImageEvent(sessionId, str(source.media_type), str(source.data)))
        }
      }
    }
  }
  return out
}
