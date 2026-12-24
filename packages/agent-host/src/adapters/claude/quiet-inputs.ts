import { centraluInputId } from '../input-receipts.js'
import type { ClaudeInput } from './sdk-query.js'

export type QuietInput = ClaudeInput & { quiet: true; answeredBy?: string; goesWithIt?: true }

export class QuietInputs {
  private readonly unanswered = new Map<string, QuietInput>()

  get open(): boolean {
    return this.unanswered.size > 0
  }

  has(id: string): boolean {
    return this.unanswered.has(id)
  }

  keep(input: ClaudeInput & { goesWithIt?: true }): QuietInput {
    const quiet: QuietInput = { ...input, quiet: true }
    this.unanswered.set(quiet.uuid, quiet)
    return quiet
  }

  takeNext(queue: ClaudeInput[]): ClaudeInput | undefined {
    const next = queue.shift()
    if (next?.ahead === undefined) return next
    const { ahead, ...message } = next
    queue.unshift(message)
    return this.keep({ text: ahead, uuid: centraluInputId(), parentNote: false, origin: { kind: 'channel', server: 'centralu' }, goesWithIt: true })
  }

  readBefore(id: string, queue: readonly ClaudeInput[]): void {
    for (const quiet of this.unanswered.values()) if (!queue.includes(quiet)) quiet.answeredBy ??= id
  }

  answeredWith(id: string): void {
    for (const [uuid, quiet] of this.unanswered) if (quiet.answeredBy === id) this.unanswered.delete(uuid)
  }

  tookResult(named: readonly string[], ranNoTurn: boolean): boolean {
    const ids = named.length === 0 && ranNoTurn ? [...this.unanswered.keys()].slice(0, 1) : named
    const only = ids.length > 0 && ids.every((id) => this.unanswered.has(id))
    for (const id of ids) this.unanswered.delete(id)
    return only
  }

  cancelled(ids: readonly string[]): ClaudeInput[] {
    const again: ClaudeInput[] = []
    for (const id of ids) {
      const quiet = this.unanswered.get(id)
      this.unanswered.delete(id)
      if (quiet && !quiet.goesWithIt) again.push({ text: quiet.text, uuid: centraluInputId(), parentNote: false, ...(quiet.origin ? { origin: quiet.origin } : {}), quiet: true })
    }
    return again
  }
}
