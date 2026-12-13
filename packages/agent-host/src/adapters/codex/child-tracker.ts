import { asObj, str } from '../../kernel/json-value.js'
import { type BackgroundTask, type NormalizedEvent, type SessionGoal } from '@cc/protocol'
import { BackgroundEvents, endedSummary } from '../background-events.js'
import { subagentSteps } from '../subagent-steps.js'
import { firstLine } from '../tool-titles.js'
import { CHILD_AGENT, codexItemOk } from './items.js'
import { goalFromCodex, messageIdOf, normalizeNotification, type Notification } from './normalize.js'

export function childSteps(sessionId: string, parentCallId: string, n: Notification): NormalizedEvent[] {
  if (n.method !== 'item/started' && n.method !== 'item/completed') return []
  const item = asObj(asObj(n.params).item)
  const type = str(item.type)
  if (type === 'agentMessage') {
    const text = n.method === 'item/completed' ? str(item.text) : ''
    return text ? subagentSteps(sessionId, parentCallId, [{ type: 'message_delta', sessionId, role: 'assistant', text, ...messageIdOf(item.id) }]) : []
  }
  if (type === 'reasoning') {
    const parts = n.method === 'item/completed' && Array.isArray(item.summary) ? item.summary.map((x) => str(x)).filter(Boolean) : []
    return parts.length ? subagentSteps(sessionId, parentCallId, [{ type: 'reasoning_delta', sessionId, text: parts.join('\n\n') }]) : []
  }
  return subagentSteps(sessionId, parentCallId, normalizeNotification(sessionId, n))
}

export function launchOf(n: Notification): { callId: string; description: string; threads: string[] } | null {
  if (n.method !== 'item/started' && n.method !== 'item/completed') return null
  const item = asObj(asObj(n.params).item)
  const callId = str(item.id)
  if (!callId) return null
  if (str(item.type) === 'subAgentActivity') {
    const thread = str(item.agentThreadId)
    return str(item.kind) === 'started' && thread ? { callId, description: str(item.agentPath) || CHILD_AGENT, threads: [thread] } : null
  }
  if (n.method !== 'item/completed' || str(item.type) !== 'collabAgentToolCall' || str(item.tool) !== 'spawnAgent') return null
  const threads = (Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []).filter((t): t is string => typeof t === 'string' && t !== '')
  return { callId, description: firstLine(str(item.prompt).trim()) || CHILD_AGENT, threads }
}

export function launchedThreads(n: Notification): string[] {
  if (n.method !== 'item/completed' || !codexItemOk(asObj(asObj(n.params).item))) return []
  return launchOf(n)?.threads ?? []
}

const GOAL_ID = 'goal'

export class CodexChildTracker {
  private readonly threads = new Map<string, { active: boolean; turnId: string | null }>()
  private readonly linked = new Map<string, { callId: string; description: string }>()
  private readonly events: BackgroundEvents
  private readonly held = new Map<string, { result: NormalizedEvent; threads: Set<string> }>()
  private done: string[] = []
  private readonly commands = new Map<string, { command: string; kept: boolean }>()
  private goal: string | null = null
  private goalStopped = false

  constructor(private readonly sessionId: string) {
    this.events = new BackgroundEvents(sessionId)
  }

  hold(result: Extract<NormalizedEvent, { type: 'tool_result' }>, threads: readonly string[]): boolean {
    const running = threads.filter((t) => !this.done.includes(t))
    if (running.length === 0) return false
    this.held.set(result.callId, { result, threads: new Set(running) })
    return true
  }

  private finished(thread: string): NormalizedEvent[] {
    this.done = [...this.done.slice(-63), thread]
    const out: NormalizedEvent[] = []
    for (const [callId, h] of this.held) {
      if (!h.threads.delete(thread) || h.threads.size > 0) continue
      this.held.delete(callId)
      out.push(h.result)
    }
    return out
  }

  link(thread: string, callId: string, description: string): NormalizedEvent[] {
    if (this.linked.has(thread)) return []
    this.linked.set(thread, { callId, description })
    return this.changed()
  }

  push(thread: string, n: Notification): NormalizedEvent[] {
    const p = asObj(n.params)
    const t = this.threads.get(thread) ?? { active: false, turnId: null }
    this.threads.set(thread, t)
    if (n.method === 'thread/status/changed') {
      const type = str(asObj(p.status).type)
      if (type === 'active') t.active = true
      else if (type === 'systemError') {
        const was = t.active
        t.active = false
        t.turnId = null
        return [...(was ? this.changed([this.ended(thread, 'failed', 'The child thread hit a system error')]) : []), ...this.finished(thread)]
      } else t.active = false
      return this.changed()
    }
    if (n.method === 'turn/started') {
      t.active = true
      t.turnId = str(asObj(p.turn).id) || t.turnId
      return this.changed()
    }
    if (n.method === 'turn/completed') {
      const raw = str(asObj(p.turn).status)
      t.active = false
      t.turnId = null
      const status = raw === 'interrupted' ? 'stopped' : raw === 'failed' ? 'failed' : 'completed'
      const message = str(asObj(asObj(p.turn).error).message)
      return [...this.changed([this.ended(thread, status, message || undefined)]), ...this.finished(thread)]
    }
    return []
  }

  own(n: Notification): NormalizedEvent[] {
    const p = asObj(n.params)
    if (n.method === 'item/started' || n.method === 'item/completed') {
      const item = asObj(p.item)
      const id = str(item.id)
      if (str(item.type) !== 'commandExecution' || !id) return []
      if (n.method === 'item/started') {
        if (!this.commands.has(id)) this.commands.set(id, { command: str(item.command), kept: false })
        return []
      }
      const c = this.commands.get(id)
      this.commands.delete(id)
      return c?.kept ? this.changed([{ ...this.keptTask(id, c.command), status: codexItemOk(item) ? 'completed' : 'failed' }]) : []
    }
    if (n.method === 'turn/started' && this.goalStopped) {
      this.goalStopped = false
      return this.changed()
    }
    if (n.method === 'turn/completed') {
      const open = [...this.commands.values()].filter((c) => !c.kept)
      for (const c of open) c.kept = true
      const stopped = this.goal !== null && !this.goalStopped && str(asObj(p.turn).status) === 'interrupted'
      if (stopped) this.goalStopped = true
      return open.length > 0 || stopped ? this.changed() : []
    }
    if (n.method === 'thread/goal/updated') return this.goalIs(goalFromCodex(asObj(p.goal)))
    if (n.method === 'thread/goal/cleared') return this.goalIs(null)
    return []
  }

  goalIs(g: SessionGoal | null): NormalizedEvent[] {
    const objective = g?.status === 'active' ? g.objective : null
    if (objective === this.goal && !this.goalStopped) return []
    this.goal = objective
    this.goalStopped = false
    return this.changed()
  }

  turnOf(thread: string): string | null {
    return this.threads.get(thread)?.turnId ?? null
  }

  release(why: string): NormalizedEvent[] {
    const live = this.live().filter((t) => t.id !== GOAL_ID)
    this.commands.clear()
    this.goal = null
    this.goalStopped = false
    for (const t of this.threads.values()) {
      t.active = false
      t.turnId = null
    }
    const held: NormalizedEvent[] = [...this.held.keys()].map((callId) => ({ type: 'tool_result', sessionId: this.sessionId, callId, ok: false, summary: why }))
    const carded = new Set(this.held.keys())
    this.held.clear()
    if (live.length === 0) return [...this.changed(), ...held]
    return [...this.changed(live.map((task) => ({ ...task, status: 'stopped' as const, summary: why })), carded), ...held]
  }

  private ended(thread: string, status: 'completed' | 'failed' | 'stopped', summary?: string): BackgroundTask | null {
    const task = this.task(thread)
    return task ? { ...task, status, ...endedSummary(summary) } : null
  }

  private task(thread: string): BackgroundTask | null {
    const link = this.linked.get(thread)
    if (!link) return null
    const t = this.threads.get(thread)
    return {
      id: thread,
      kind: 'agent',
      description: link.description,
      parentCallId: link.callId,
      stopsWithTurn: false,
      stoppable: !!t?.turnId,
      status: 'running',
    }
  }

  private keptTask(id: string, command: string): BackgroundTask {
    return { id, kind: 'shell', description: firstLine(command.trim()) || 'Command', parentCallId: id, stopsWithTurn: false, stoppable: false, status: 'running' }
  }

  private live(): BackgroundTask[] {
    const out: BackgroundTask[] = []
    for (const [thread, t] of this.threads) {
      const task = t.active ? this.task(thread) : null
      if (task) out.push(task)
    }
    for (const [id, c] of this.commands) if (c.kept) out.push(this.keptTask(id, c.command))
    if (this.goal !== null && !this.goalStopped) out.push({ id: GOAL_ID, kind: 'other', description: `Goal: ${firstLine(this.goal.trim())}`, stopsWithTurn: false, stoppable: false, status: 'running' })
    return out
  }

  private changed(ended: (BackgroundTask | null)[] = [], carded?: ReadonlySet<string>): NormalizedEvent[] {
    return this.events.event(
      this.live(),
      ended.filter((t): t is BackgroundTask => t !== null),
      false,
      carded,
    )
  }
}
