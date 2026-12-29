import type { NormalizedEvent } from '@cc/protocol'
import { subagentSteps } from '../subagent-steps.js'
import { AcpNormalizer } from './normalize.js'
import { readToolCall, type AcpToolShape } from './profile.js'
import { blockText, type SessionUpdate, type ToolCallFields } from './wire.js'

type Text = Extract<NormalizedEvent, { type: 'message_delta' | 'reasoning_delta' }>
type Child = { callId: string; prompt: string; id: string | null; normalizer: AcpNormalizer; text: Text | null }

export class ChildSessions {
  private children: Child[] = []

  constructor(
    private readonly sessionId: string,
    private readonly shape: AcpToolShape | undefined,
  ) {}

  called(call: ToolCallFields, starts: boolean): void {
    const prompt = starts ? this.shape?.childPrompt?.(call) : null
    if (typeof prompt === 'string') this.children.push({ callId: call.toolCallId, prompt, id: null, normalizer: new AcpNormalizer(this.sessionId, this.shape?.mcpCallOf), text: null })
    if (call.status === 'failed') this.children = this.children.filter((c) => c.callId !== call.toolCallId || c.id !== null)
  }

  update(id: string, u: SessionUpdate): NormalizedEvent[] {
    const child = this.children.find((c) => c.id === id)
    if (child) return this.steps(child, child.normalizer.update(u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update' ? readToolCall(this.shape, u) : u))
    const prompt = u.sessionUpdate === 'user_message_chunk' ? blockText(u.content) : null
    const waiting = this.children.findLast((c) => c.id === null && c.prompt === prompt)
    if (waiting) waiting.id = id
    return []
  }

  ended(id: string): NormalizedEvent[] {
    const child = this.children.find((c) => c.id === id)
    this.children = this.children.filter((c) => c !== child)
    return child ? this.steps(child, child.normalizer.endTurn(), true) : []
  }

  private steps(child: Child, events: readonly NormalizedEvent[], over = false): NormalizedEvent[] {
    const whole: NormalizedEvent[] = []
    for (const e of events) {
      const text = e.type === 'message_delta' || e.type === 'reasoning_delta' ? e : null
      const joins = text !== null && text.type === child.text?.type
      if (child.text && !joins) whole.push(child.text)
      child.text = joins ? { ...text, text: `${child.text?.text ?? ''}${text.text ?? ''}` } : text
      if (!text) whole.push(e)
    }
    if (over && child.text) whole.push(child.text)
    return subagentSteps(this.sessionId, child.callId, whole)
  }
}
