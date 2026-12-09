import { asObj, str } from '../../kernel/json-value.js'
import { type BackgroundTask, type NormalizedEvent, type SessionGoal } from '@cc/protocol'
import { BackgroundEvents, endedSummary } from '../background-events.js'
import { subagentSteps } from '../subagent-steps.js'
import { firstLine } from '../tool-titles.js'
import { CHILD_AGENT, codexItemOk } from './items.js'
import { goalFromCodex, messageIdOf, normalizeNotification, type Notification } from './normalize.js'

/**
 * A child thread's notification, as steps of its `spawnAgent` call (#222). Measured (scripts/probe-codex-subagent.mts,
 * codex-cli 0.160.0 and 0.153.4): the child's `item/started` and `item/completed` (its `userMessage`, reasoning,
 * commands, `agentMessage`) arrive on the parent's connection with the child's `threadId`; steps are read from them alone:
 *
 *   - text and reasoning from the **completed** item (`text`, `summary`), whole. The child's deltas are not read:
 *     a step is one row (see `SubagentStep`), and the completed item carries the same text again
 *   - a tool call when its item starts, its result when it completes, exactly as the parent's own (`input` and
 *     `output` included, #221)
 *   - its prompt is not a step: it is the launch call's own `prompt`, already on the parent's card
 *
 * A child's changed file is in this session's folder, so `files_touched` goes out as the parent's, as Claude's subagents
 * do (#98). Everything else a child sends (its turn and status, usage, images) is not part of its record here.
 */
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
  // The rest as the parent's own items are read: calls and results, and the files they changed (adapters/subagent-steps.ts)
  return subagentSteps(sessionId, parentCallId, normalizeNotification(sessionId, n))
}

/**
 * The launch call an item names, with the child threads it started and how the card reads (#222, #2553):
 *   - v1: a completed `spawnAgent` collab call names them in `receiverThreadIds`; the card reads as the prompt's first line.
 *   - v2 (codex-cli 0.172.0, recordings/codex-0.172.0/subagents-v2.jsonl): a `subAgentActivity` of kind `started`, which names the one
 *     child as `agentThreadId` as soon as it starts, before the child's first notification; the card reads as the child's `agentPath`.
 */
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

/** The child threads a completed launch call started, none for any other item (#222, #843); a call that failed started none that count */
export function launchedThreads(n: Notification): string[] {
  if (n.method !== 'item/completed' || !codexItemOk(asObj(asObj(n.params).item))) return []
  return launchOf(n)?.threads ?? []
}

/** The background list's entry for the thread's active goal: one per thread */
const GOAL_ID = 'goal'

/**
 * A Codex session's background work: its child agents (#290; measured in docs/agent-host/adapters/contract.md), and what
 * its own thread keeps going after a turn (#2027). The list keeps the session from sleep or a CLI swap (`sessionIdle`).
 *
 * - A command item stays `inProgress` until its process exits (recorded: `long-command`, codex-cli 0.160.0), so one the
 *   `turn/completed` leaves open is listed (kind `shell`) until its `item/completed` comes or the process ends.
 * - An `active` goal is listed (kind `other`) until cleared, completed or paused: Codex runs its turns itself, which a sleep would
 *   end; the goal lives in the thread (a wake reads it back). A Stop leaves it `active` with no turn started in 90 s (codex-cli
 *   0.160.0), so after an interrupted turn it is unlisted until `thread/goal/updated` or a turn starts (#2248).
 * - A child's first notification can precede the `spawnAgent` `item/completed` that names it, so it is kept and listed once
 *   named. It ends with `{idle}` and `turn/completed` in either order, or `{systemError}`; stoppable only while its turn id is known. Nested
 *   children are linked by that call and listed alike; a resumed thread's child is never named here, so it is not listed.
 */
export class CodexChildTracker {
  private readonly threads = new Map<string, { active: boolean; turnId: string | null }>()
  /** Linked children: thread to its launch call and description. Only these are listed. */
  private readonly linked = new Map<string, { callId: string; description: string }>()
  /** The events, by the rule both adapters share (`BackgroundEvents`): a repeat of the last list is not sent */
  private readonly events: BackgroundEvents
  /**
   * Launch cards held open while the children they started run (#843). A `spawnAgent` item completes the moment the
   * child starts (measured: its `item/completed` names the child's thread before the child has done anything), so its
   * card closed at once, and the screen, which draws live output only on an open card, never showed the child's steps
   * (`childSteps`). The result is held until every child it named ends, as a Claude background agent's card stays open
   * until its `task_notification`.
   */
  private readonly held = new Map<string, { result: NormalizedEvent; threads: Set<string> }>()
  /** Children whose turn already ended, so a launch result arriving after that is not held (the latest few) */
  private done: string[] = []
  /** The session's own commands started and not completed, by item id; `kept` once a turn ended with it running (#2027) */
  private readonly commands = new Map<string, { command: string; kept: boolean }>()
  /** The objective of the thread's goal while it is active (#2027) */
  private goal: string | null = null
  /** Whether the active goal is left idle by a stopped turn: not listed until Codex says more of it or a turn starts */
  private goalStopped = false

  constructor(private readonly sessionId: string) {
    this.events = new BackgroundEvents(sessionId)
  }

  /** A launch call's result, held while the children it started run; false when it goes out now (none still runs) */
  hold(result: Extract<NormalizedEvent, { type: 'tool_result' }>, threads: readonly string[]): boolean {
    const running = threads.filter((t) => !this.done.includes(t))
    if (running.length === 0) return false
    this.held.set(result.callId, { result, threads: new Set(running) })
    return true
  }

  /** A child's turn ended: the launch results that waited only on it go out */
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

  /** A launch call named this thread (`launchOf`). */
  link(thread: string, callId: string, description: string): NormalizedEvent[] {
    if (this.linked.has(thread)) return []
    this.linked.set(thread, { callId, description })
    return this.changed()
  }

  /** A notification from a thread that is not the parent's. */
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

  /** A notification of the session's own thread: the commands and the goal it keeps past a turn (#2027) */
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

  /** The thread's goal as read: a notification, or `thread/goal/get` on resume */
  goalIs(g: SessionGoal | null): NormalizedEvent[] {
    const objective = g?.status === 'active' ? g.objective : null
    if (objective === this.goal && !this.goalStopped) return []
    this.goal = objective
    this.goalStopped = false
    return this.changed()
  }

  /** The turn to interrupt to stop this child, if one is running. */
  turnOf(thread: string): string | null {
    return this.threads.get(thread)?.turnId ?? null
  }

  /** The app-server went away and its child threads with it. */
  release(why: string): NormalizedEvent[] {
    // The goal is the thread's and outlives the process: it leaves the list with no ending (nothing runs it now; a resume reads it back)
    const live = this.live().filter((t) => t.id !== GOAL_ID)
    this.commands.clear()
    this.goal = null
    this.goalStopped = false
    for (const t of this.threads.values()) {
      t.active = false
      t.turnId = null
    }
    // A launch card still held open closes with the reason, as a Claude agent that never reported back does
    const held: NormalizedEvent[] = [...this.held.keys()].map((callId) => ({ type: 'tool_result', sessionId: this.sessionId, callId, ok: false, summary: why }))
    const carded = new Set(this.held.keys())
    this.held.clear()
    if (live.length === 0) return [...this.changed(), ...held]
    // A child whose launch card was just closed with the reason leaves no line of its own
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

  /** The event when the live set or an ending moved; nothing when neither did. */
  private changed(ended: (BackgroundTask | null)[] = [], carded?: ReadonlySet<string>): NormalizedEvent[] {
    return this.events.event(
      this.live(),
      ended.filter((t): t is BackgroundTask => t !== null),
      false,
      carded,
    )
  }
}
