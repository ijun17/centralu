import type { BackgroundTask, NormalizedEvent } from '@cc/protocol'
import { BackgroundEvents, endedSummary } from '../background-events.js'
import { subagentSteps } from '../subagent-steps.js'
import { toolResultEvent } from '../tool-result.js'
import { AcpNormalizer } from './normalize.js'
import { readToolCall, type AcpToolShape, type TaskNews } from './profile.js'
import { blockText, type SessionUpdate, type ToolCallFields } from './wire.js'

type Text = Extract<NormalizedEvent, { type: 'message_delta' | 'reasoning_delta' }>
type Child = { callId: string; title: string; prompt: string; id: string | null; normalizer: AcpNormalizer; text: Text | null }

const MAIN_CONVERSATION = ''

export class ChildSessions {
  private children: Child[] = []
  private tasks: BackgroundTask[] = []
  private readonly events: BackgroundEvents
  private readonly endedEarly = new Map<string, TaskNews>()

  constructor(
    private readonly sessionId: string,
    private readonly shape: AcpToolShape | undefined,
  ) {
    this.events = new BackgroundEvents(sessionId)
  }

  called(call: ToolCallFields): void {
    const starts = call.status !== 'completed' && call.status !== 'failed' && !this.children.some((c) => c.callId === call.toolCallId)
    const prompt = starts ? this.shape?.childPrompt?.(call) : null
    if (typeof prompt === 'string') this.add({ callId: call.toolCallId, title: call.title ?? '', prompt, id: null })
    if (call.status === 'failed') this.children = this.children.filter((c) => c.callId !== call.toolCallId || c.id !== null)
  }

  step(call: ToolCallFields, sessionUpdate: 'tool_call' | 'tool_call_update'): NormalizedEvent[] | null {
    const id = this.shape?.childOfStep?.(call)
    if (!id) return null
    const [waiting, ...others] = this.children.filter((c) => c.id === null)
    const child = this.children.find((c) => c.id === id) ?? (waiting && !others.length ? waiting : this.add({ callId: MAIN_CONVERSATION, title: '', prompt: '', id }))
    child.id = id
    return child.callId === MAIN_CONVERSATION ? null : this.steps(child, child.normalizer.update({ ...call, sessionUpdate }))
  }

  private add(child: Pick<Child, 'callId' | 'title' | 'prompt' | 'id'>): Child {
    const added = { ...child, normalizer: new AcpNormalizer(this.sessionId, this.shape?.mcpCallOf), text: null }
    this.children.push(added)
    return added
  }

  task(id: string): BackgroundTask | undefined {
    return this.tasks.find((t) => t.id === id)
  }

  goesOn(call: ToolCallFields): NormalizedEvent[] | null {
    const child = call.status === 'completed' ? this.children.find((c) => c.callId === call.toolCallId) : undefined
    const id = child && this.shape?.background?.childOf(call)
    if (!child || !id) return null
    child.id = id
    const early = this.endedEarly.get(id)
    return [
      { type: 'tool_output_delta', sessionId: this.sessionId, callId: child.callId, text: 'Running in the background\n' },
      ...this.told([{ id, kind: 'agent', description: child.title, parentCallId: child.callId, stopsWithTurn: !this.shape?.background?.agentsOutliveTurn, stoppable: true, status: 'running' }]),
      ...(early ? this.told([early]) : []),
    ]
  }

  told(news: readonly TaskNews[]): NormalizedEvent[] {
    const cards = news.flatMap((n) => (n.kind === 'agent' && n.status !== 'running' ? this.ended(n) : []))
    const ended = news.flatMap((n) => (n.status === 'running' ? [] : this.tasks.filter((t) => t.id === n.id).map((t) => ({ ...t, status: n.status, ...endedSummary(n.text) }))))
    this.tasks = [...this.tasks.filter((t) => !news.some((n) => n.id === t.id && n.status !== 'running')), ...news.filter((n) => n.status === 'running' && !this.task(n.id))]
    return [...cards, ...this.events.event(this.tasks, ended, false, new Set(ended.flatMap((t) => t.parentCallId ?? [])))]
  }

  turnOver(): NormalizedEvent[] {
    this.endedEarly.clear()
    if (!this.shape?.childOfStep) return []
    this.children = this.children.filter((c) => c.id !== null)
    return this.children.flatMap((c) => this.steps(c, c.normalizer.endTurn(), true))
  }

  release(text: string): NormalizedEvent[] {
    return this.told(this.tasks.map((t) => ({ ...t, status: 'stopped', text })))
  }

  update(id: string, u: SessionUpdate): NormalizedEvent[] {
    const child = this.children.find((c) => c.id === id)
    if (child) return this.steps(child, child.normalizer.update(u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update' ? readToolCall(this.shape, u) : u))
    const prompt = u.sessionUpdate === 'user_message_chunk' ? blockText(u.content) : null
    const waiting = this.children.findLast((c) => c.id === null && c.prompt === prompt)
    if (waiting) waiting.id = id
    return []
  }

  private ended(end: TaskNews): NormalizedEvent[] {
    const child = this.children.find((c) => c.id === end.id)
    if (!child) {
      this.endedEarly.set(end.id, end)
      return []
    }
    this.children = this.children.filter((c) => c !== child)
    const steps = this.steps(child, child.normalizer.endTurn(), true)
    return this.task(end.id) ? [...steps, toolResultEvent(this.sessionId, child.callId, end.status === 'completed', end.text ?? '')] : steps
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
