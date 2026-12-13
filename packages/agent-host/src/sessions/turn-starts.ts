import type { TurnBy } from '@cc/protocol'

const KEPT_INPUTS = 1_000

export type InputSource = TurnBy | 'centralu'

export class TurnStarts {
  private readonly inputs = new Map<string, InputSource>()
  private readonly running = new Map<string, TurnBy>()

  noted(inputId: string, source: InputSource): void {
    this.inputs.delete(inputId)
    this.inputs.set(inputId, source)
    for (const id of this.inputs.keys()) {
      if (this.inputs.size <= KEPT_INPUTS) break
      this.inputs.delete(id)
    }
  }

  opened(sessionId: string, started: readonly string[], previous: TurnBy | null): void {
    const own = started.filter((id) => this.inputs.get(id) !== 'centralu')
    const by = own.length > 0 ? (own.every((id) => this.inputs.get(id) === 'agentMail') ? 'agentMail' : 'person') : started.length > 0 ? previous : 'person'
    if (by === null) this.running.delete(sessionId)
    else this.running.set(sessionId, by)
  }

  joinedByPerson(sessionId: string): void {
    if (this.running.has(sessionId)) this.running.set(sessionId, 'person')
  }

  ended(sessionId: string, taken: readonly string[] | null | undefined): TurnBy | null {
    const by = this.running.get(sessionId) ?? null
    this.running.delete(sessionId)
    const took = taken ?? []
    const personJoined = took.some((id) => this.inputs.get(id) === 'person')
    for (const id of took) this.inputs.delete(id)
    return by === null ? null : personJoined ? 'person' : by
  }
}
