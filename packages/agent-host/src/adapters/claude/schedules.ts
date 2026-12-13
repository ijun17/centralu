import type { BackgroundTask } from '@cc/protocol'
import { isObj } from '../../kernel/json-value.js'
import { contentBlocks, str, type Json } from './json.js'
import { DAY_MS } from '../../kernel/time-constants.js'

const SCHEDULE_TOOLS: ReadonlySet<string> = new Set(['ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList'])

const CRON_EXPIRY_MS = 7 * DAY_MS
const WAKEUP_MAX_S = 3600

type Timer = { id: string; due: number; description: string }

const clock = (t: number) => {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export class ClaudeSchedules {
  private readonly calls = new Map<string, { name: string; input: Json }>()
  private readonly wakeups = new Map<string, Timer>()
  private readonly crons = new Map<string, Timer>()
  private readonly unnamed = new Set<string>()

  constructor(private readonly now: () => number) {}

  push(m: Json): boolean {
    const content = contentBlocks(m)
    if (content.length === 0) return this.prune()
    if (str(m.type) === 'assistant') {
      for (const b of content) {
        if (str(b.type) === 'tool_use' && SCHEDULE_TOOLS.has(str(b.name))) this.calls.set(str(b.id), { name: str(b.name), input: (b.input ?? {}) as Json })
      }
      return this.prune()
    }
    const results = content.filter((b) => str(b.type) === 'tool_result')
    let changed = this.prune()
    for (const b of results) {
      const id = str(b.tool_use_id)
      const call = this.calls.get(id)
      if (!call) continue
      this.calls.delete(id)
      if (b.is_error === true) continue
      const out = (results.length === 1 ? (m.tool_use_result ?? {}) : {}) as Json
      changed = this.apply(id, call, out) || changed
    }
    return changed
  }

  private apply(callId: string, call: { name: string; input: Json }, out: Json): boolean {
    const now = this.now()
    if (call.name === 'ScheduleWakeup') {
      if (call.input.stop === true || out.stopped === true) {
        const had = this.wakeups.size > 0
        this.wakeups.clear()
        return had
      }
      const asked = typeof call.input.delaySeconds === 'number' ? Math.min(Math.max(call.input.delaySeconds, 60), WAKEUP_MAX_S) : WAKEUP_MAX_S
      const due = typeof out.scheduledFor === 'number' ? out.scheduledFor : now + asked * 1000
      const reason = str(call.input.reason)
      this.wakeups.set(callId, { id: `schedule-wakeup-${callId}`, due, description: `Wakes itself at ${clock(due)} (/loop)${reason ? `: ${reason}` : ''}` })
      return true
    }
    if (call.name === 'CronCreate') {
      const jobId = str(out.id) || callId
      if (!str(out.id)) this.unnamed.add(jobId)
      const when = str(out.humanSchedule) || str(call.input.cron)
      this.crons.set(jobId, { id: `schedule-cron-${jobId}`, due: now + CRON_EXPIRY_MS, description: `Scheduled prompt, ${when}` })
      return true
    }
    if (call.name === 'CronDelete') {
      if (this.crons.delete(str(call.input.id) || str(out.id))) return true
      const guess = [...this.unnamed].find((k) => this.crons.has(k))
      if (!guess) return false
      this.unnamed.delete(guess)
      return this.crons.delete(guess)
    }
    if (call.name === 'CronList' && Array.isArray(out.jobs)) {
      const jobs = out.jobs.filter(isObj)
      const listed = new Set(jobs.map((j) => str(j.id)))
      let changed = false
      for (const id of [...this.crons.keys()]) if (!listed.has(id)) changed = this.crons.delete(id) || changed
      for (const j of jobs) {
        const id = str(j.id)
        if (!id || this.crons.has(id)) continue
        this.crons.set(id, { id: `schedule-cron-${id}`, due: now + CRON_EXPIRY_MS, description: `Scheduled prompt, ${str(j.humanSchedule) || str(j.cron)}` })
        changed = true
      }
      return changed
    }
    return false
  }

  prune(): boolean {
    const now = this.now()
    let changed = false
    for (const map of [this.wakeups, this.crons]) {
      for (const [k, t] of map) if (t.due <= now) changed = map.delete(k) || changed
    }
    return changed
  }

  nextDue(): number | null {
    const dues = [...this.wakeups.values(), ...this.crons.values()].map((t) => t.due)
    return dues.length > 0 ? Math.min(...dues) : null
  }

  live(): BackgroundTask[] {
    return [...this.wakeups.values(), ...this.crons.values()].map((t) => ({
      id: t.id,
      kind: 'other' as const,
      description: t.description,
      stoppable: false,
      timer: true,
      status: 'running' as const,
    }))
  }

  release(): BackgroundTask[] {
    const gone = this.live()
    this.calls.clear()
    this.wakeups.clear()
    this.crons.clear()
    this.unnamed.clear()
    return gone
  }
}
