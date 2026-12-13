import type { EventSink } from '../contract.js'
import type { ClaudeBackgroundTracker } from './background-tracker.js'

export type ScheduleLookHost = {
  readonly sessionId: string
  emit: EventSink
  closed(): boolean
  tasks: ClaudeBackgroundTracker
}

export class ClaudeScheduleLook {
  private scheduleLook: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly host: ScheduleLookHost) {}

  arm(): void {
    if (this.scheduleLook) clearTimeout(this.scheduleLook)
    this.scheduleLook = null
    const due = this.host.tasks.nextDue()
    if (due === null || this.host.closed()) return
    this.scheduleLook = setTimeout(() => {
      this.scheduleLook = null
      for (const e of this.host.tasks.tick()) this.host.emit(e)
      this.arm()
    }, Math.max(0, due - Date.now()) + 1000)
    this.scheduleLook.unref?.()
  }

  stop(): void {
    if (this.scheduleLook) clearTimeout(this.scheduleLook)
    this.scheduleLook = null
  }
}
