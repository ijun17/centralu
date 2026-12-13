import type { NormalizedEvent, SessionActivity } from '@cc/protocol'

export class RetryActivity {
  private retrying = false
  private before: SessionActivity | null = null

  constructor(private readonly sessionId: string) {}

  admit(activity: SessionActivity | null): boolean {
    if (activity === 'retrying') {
      if (this.retrying) return false
      this.retrying = true
      return true
    }
    this.before = activity
    this.retrying = false
    return true
  }

  resumed(): NormalizedEvent | null {
    if (!this.retrying) return null
    this.retrying = false
    return { type: 'activity', sessionId: this.sessionId, activity: this.before }
  }

  ended(): void {
    this.retrying = false
    this.before = null
  }
}
