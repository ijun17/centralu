import type { BackgroundTask, NormalizedEvent } from '@cc/protocol'
import { isObj } from '../../kernel/json-value.js'
import { str, type Json } from './json.js'
import { ClaudeSchedules } from './schedules.js'
import { BackgroundEvents, endedSummary } from '../background-events.js'

type TaskInfo = { kind: BackgroundTask['kind']; description: string; parentCallId?: string; ambient?: boolean; nested?: boolean }

function taskKind(type: string): BackgroundTask['kind'] {
  if (/agent|teammate/.test(type)) return 'agent'
  if (/bash|shell/.test(type)) return 'shell'
  if (/mcp|monitor/.test(type)) return 'mcp'
  return 'other'
}

export class ClaudeBackgroundTracker {
  private live: string[] = []
  private readonly seen = new Set<string>()
  private readonly info = new Map<string, TaskInfo>()
  private readonly schedules: ClaudeSchedules
  private readonly events: BackgroundEvents

  constructor(
    sessionId: string,
    now: () => number = Date.now,
  ) {
    this.schedules = new ClaudeSchedules(now)
    this.events = new BackgroundEvents(sessionId)
  }

  nextDue(): number | null {
    return this.schedules.nextDue()
  }

  tick(): NormalizedEvent[] {
    return this.schedules.prune() ? this.event() : []
  }

  push(m: Json, cards?: ReadonlySet<string>): NormalizedEvent[] {
    if (str(m.type) === 'assistant' || str(m.type) === 'user') {
      const changed = this.schedules.push(m)
      return changed ? this.event() : []
    }
    if (str(m.type) !== 'system') return []
    const subtype = str(m.subtype)
    if (subtype === 'background_tasks_changed') {
      const tasks = Array.isArray(m.tasks) ? m.tasks.filter(isObj) : []
      this.live = []
      for (const t of tasks) {
        const id = str(t.task_id)
        if (!id) continue
        const prev = this.info.get(id)
        this.info.set(id, {
          ...prev,
          kind: taskKind(str(t.task_type)),
          description: str(t.description, prev?.description ?? ''),
          ...(t.ambient === true ? { ambient: true } : { ambient: undefined }),
        })
        this.live.push(id)
        this.seen.add(id)
      }
      return this.event(undefined, true)
    }
    if (subtype === 'task_started' || subtype === 'task_updated') {
      const id = str(m.task_id)
      const prev = this.info.get(id)
      if (!id) return []
      if (subtype === 'task_started') {
        const callId = str(m.tool_use_id)
        const depth = typeof m.spawn_depth === 'number' ? m.spawn_depth : 1
        this.info.set(id, {
          ...prev,
          kind: str(m.task_type) ? taskKind(str(m.task_type)) : (prev?.kind ?? 'other'),
          description: prev?.description || str(m.description),
          ...(callId ? { parentCallId: callId } : {}),
          ...(m.owned_by_subagent === true || depth > 1 ? { nested: true } : {}),
          ...(m.ambient === true ? { ambient: true } : {}),
        })
      } else {
        const description = str((m.patch as Json | undefined)?.description)
        if (!prev || !description) return []
        this.info.set(id, { ...prev, description })
      }
      return this.live.includes(id) ? this.event() : []
    }
    if (subtype === 'task_notification') {
      const id = str(m.task_id)
      const known = this.info.get(id)
      this.info.delete(id)
      if (!this.seen.has(id)) return []
      this.seen.delete(id)
      this.live = this.live.filter((x) => x !== id)
      const raw = str(m.status)
      const status = raw === 'failed' || raw === 'stopped' ? raw : 'completed'
      return this.event([{ ...this.entry(id, known), status, ...endedSummary(str(m.summary)) }], undefined, cards)
    }
    return []
  }

  get running(): boolean {
    return this.live.length > 0
  }

  release(why: string, cards?: ReadonlySet<string>): NormalizedEvent[] {
    const timers = this.schedules.release().map((t) => ({ ...t, status: 'stopped' as const, summary: why }))
    if (this.live.length === 0 && timers.length === 0) {
      this.info.clear()
      this.seen.clear()
      return []
    }
    const ended = [...this.live.map((id) => ({ ...this.entry(id, this.info.get(id)), status: 'stopped' as const, summary: why })), ...timers]
    this.live = []
    this.info.clear()
    this.seen.clear()
    return this.event(ended, undefined, cards)
  }

  private entry(id: string, i: TaskInfo | undefined): BackgroundTask {
    const kind = i?.kind ?? 'other'
    const stopsWithTurn = i?.nested ? undefined : kind === 'agent' ? true : kind === 'shell' ? false : undefined
    return {
      id,
      kind,
      description: i?.description || id,
      ...(i?.parentCallId ? { parentCallId: i.parentCallId } : {}),
      ...(i?.ambient ? { ambient: true } : {}),
      ...(stopsWithTurn !== undefined ? { stopsWithTurn } : {}),
      stoppable: true,
      status: 'running',
    }
  }

  private event(ended?: BackgroundTask[], snapshot?: true, cards?: ReadonlySet<string>): NormalizedEvent[] {
    return this.events.event([...this.live.map((id) => this.entry(id, this.info.get(id))), ...this.schedules.live()], ended, snapshot, cards)
  }
}
