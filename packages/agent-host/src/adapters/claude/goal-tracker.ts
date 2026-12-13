import type { NormalizedEvent, SessionGoal } from '@cc/protocol'
import { str, type Json } from './json.js'

function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return (content as Json[]).filter((b) => str(b?.type) === 'text').map((b) => str(b.text)).join('')
}

export class ClaudeGoalTracker {
  private goal: SessionGoal | null = null
  private replies = 0
  private drove = false
  private announced = false

  constructor(private readonly sessionId: string) {}

  commandSent(): void {
    this.replies++
  }

  seed(goal: SessionGoal | null | undefined): void {
    if (goal && goal.status === 'active') this.goal = goal
  }

  push(m: Json, opts: { streamed: boolean; interrupted: boolean }): NormalizedEvent[] {
    const type = str(m.type)
    if (type === 'active_goal') {
      this.announced = true
      return []
    }
    if (this.announced) return []

    if (type === 'stream_event' && str((m.event as Json | undefined)?.type) === 'message_start') {
      if (this.goal) this.drove = true
      return []
    }

    if (type === 'assistant' && this.replies > 0 && !opts.streamed) {
      const reply = this.readReply(textOfContent((m.message as Json | undefined)?.content))
      if (reply === undefined) return []
      this.replies--
      if (reply === 'other') return []
      return this.set(reply)
    }

    if (type === 'user' && m.isSynthetic === true && this.goal) {
      const prefix = `Stop hook feedback:\n[${this.goal.objective}]: `
      const text = textOfContent((m.message as Json | undefined)?.content)
      if (!text.startsWith(prefix)) return []
      const reason = text.slice(prefix.length).trim()
      return this.set({ ...this.goal, iterations: (this.goal.iterations ?? 0) + 1, ...(reason ? { reason } : {}) })
    }

    if (type === 'result') {
      const drove = this.drove
      this.drove = false
      const success = str(m.subtype) === 'success' && m.is_error !== true
      if (this.goal && drove && success && !opts.interrupted) return this.set(null)
    }
    return []
  }

  private readReply(text: string): SessionGoal | null | 'other' | undefined {
    const set = /^Goal set: ([\s\S]+)$/.exec(text)
    if (set) return { objective: set[1]!.trim(), status: 'active' }
    const active = /^Goal active: ([\s\S]+?) \((not yet evaluated|(\d+) turns?)\)(?:\nLast check: ([\s\S]*))?$/.exec(text)
    if (active) {
      const reason = active[4]?.trim()
      return {
        objective: active[1]!.trim(),
        status: 'active',
        ...(active[3] ? { iterations: Number(active[3]) } : {}),
        ...(reason ? { reason } : {}),
      }
    }
    if (/^Goal cleared: /.test(text) || /^No goal set/.test(text)) return null
    if (/^\/goal /.test(text) || /^Goal condition is limited to /.test(text)) return 'other'
    return undefined
  }

  private set(goal: SessionGoal | null): NormalizedEvent[] {
    if (goal === null && this.goal === null) return []
    this.goal = goal
    return [{ type: 'goal', sessionId: this.sessionId, goal }]
  }
}
