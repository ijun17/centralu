import type { TurnBy } from '@cc/protocol'

/** Inputs whose source is kept at once: an input a tool never takes is let go, oldest first */
const KEPT_INPUTS = 1_000

/** Whose an input is: Centralu's own (a compaction's next step, a continue, an update's note) is no one's and decides nothing */
export type InputSource = TurnBy | 'centralu'

/**
 * What started each session's running turn (#2816), from the named inputs it opened from (`turnStartInputs`) and took (`turnInputs`):
 * the person's input makes it theirs (owner, 2026-12-12); a tool that names no input leaves it unknown, and the Inbox lists it as before
 */
export class TurnStarts {
  private readonly inputs = new Map<string, InputSource>()
  private readonly running = new Map<string, TurnBy>()

  /** An input given a session under `inputId` */
  noted(inputId: string, source: InputSource): void {
    this.inputs.delete(inputId)
    this.inputs.set(inputId, source)
    for (const id of this.inputs.keys()) {
      if (this.inputs.size <= KEPT_INPUTS) break
      this.inputs.delete(id)
    }
  }

  /** A turn opened from these inputs; one only Centralu's input opened carries on `previous`, what started the last turn */
  opened(sessionId: string, started: readonly string[], previous: TurnBy | null): void {
    const own = started.filter((id) => this.inputs.get(id) !== 'centralu')
    const by = own.length > 0 ? (own.every((id) => this.inputs.get(id) === 'agentMail') ? 'agentMail' : 'person') : started.length > 0 ? previous : 'person'
    if (by === null) this.running.delete(sessionId)
    else this.running.set(sessionId, by)
  }

  /** The person's input went into the running turn, for a tool that merges input into the turn it runs (no `turnInputs`, Codex) */
  joinedByPerson(sessionId: string): void {
    if (this.running.has(sessionId)) this.running.set(sessionId, 'person')
  }

  /** The turn ended, having taken these inputs (null or absent: the tool cannot say): what started it, or null when unknown */
  ended(sessionId: string, taken: readonly string[] | null | undefined): TurnBy | null {
    const by = this.running.get(sessionId) ?? null
    this.running.delete(sessionId)
    const took = taken ?? []
    const personJoined = took.some((id) => this.inputs.get(id) === 'person')
    for (const id of took) this.inputs.delete(id)
    return by === null ? null : personJoined ? 'person' : by
  }
}
