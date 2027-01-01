import type { NormalizedEvent, TurnBy } from '@cc/protocol'
import type { InputReports } from '../adapters/contract.js'
import { QUEUED_AT_CLOSE, undeliveredNotice } from '../adapters/session-kit.js'

export type InputSource = TurnBy | 'centralu'

type Input = { sessionId: string; source: InputSource; row: number | null; taken: boolean }

export class TurnStarts {
  private readonly inputs = new Map<string, Input>()
  private readonly running = new Map<string, { by: TurnBy | null; inputs: Input[] }>()

  constructor(
    private readonly takeBack: (sessionId: string, row: number) => string | null,
    private readonly say: (e: NormalizedEvent) => void,
  ) {}

  given(sessionId: string, inputId: string, source: InputSource, row: number | null, atRest: boolean): void {
    const input: Input = { sessionId, source, row, taken: false }
    this.inputs.set(inputId, input)
    if (atRest) this.running.set(sessionId, { by: null, inputs: [...(this.running.get(sessionId)?.inputs ?? []).filter((i) => !i.taken), input] })
  }

  reports(sessionId: string): InputReports {
    const mark = (taken: boolean) => (ids: readonly string[]) => {
      for (const input of this.known(ids)) input.taken = taken
    }
    return {
      took: mark(true),
      lost: mark(false),
      dropped: (ids, when, closed) => this.giveBack(sessionId, ids, when, closed),
    }
  }

  neverBegan(sessionId: string): () => boolean {
    const opening = this.running.get(sessionId)?.inputs ?? []
    return () => opening.some((i) => i.row !== null) && opening.every((i) => !i.taken)
  }

  closed(sessionId: string): void {
    const ids = this.of(sessionId)
    this.giveBack(sessionId, ids, QUEUED_AT_CLOSE, true)
    for (const id of ids) this.inputs.delete(id)
    const turn = this.running.get(sessionId)
    if (turn) turn.inputs = []
  }

  private giveBack(sessionId: string, ids: readonly string[], when: string, closed?: boolean): void {
    const undecided = closed ? this.known(this.of(sessionId).filter((id) => !ids.includes(id))).flatMap((i) => (i.taken ? [] : (i.row ?? []))) : []
    const turn = this.running.get(sessionId)
    const back = ids.flatMap((id) => {
      const input = this.inputs.get(id)
      if (!input || input.taken || undecided.some((row) => row < (input.row ?? 0))) return []
      this.inputs.delete(id)
      if (turn && !closed) turn.inputs = turn.inputs.filter((i) => i !== input)
      return input.row ?? []
    }).sort((a, b) => a - b)
    const said = undeliveredNotice(sessionId, back.length, when, back.flatMap((row) => this.takeBack(sessionId, row) ?? []), closed)
    if (said) this.say(said)
  }

  opened(sessionId: string, started: readonly string[], previous: TurnBy | null): void {
    const own = started.filter((id) => this.inputs.get(id)?.source !== 'centralu')
    const by = own.length > 0 ? (own.every((id) => this.inputs.get(id)?.source === 'agentMail') ? 'agentMail' : 'person') : started.length > 0 ? previous : 'person'
    this.running.set(sessionId, { by, inputs: this.known(started) })
  }

  joinedByPerson(sessionId: string): void {
    const turn = this.running.get(sessionId)
    if (turn?.by) turn.by = 'person'
  }

  ended(sessionId: string, taken: readonly string[] | null | undefined): TurnBy | null {
    const by = this.running.get(sessionId)?.by ?? null
    this.running.delete(sessionId)
    const took = taken ?? this.of(sessionId).filter((id) => this.inputs.get(id)?.taken)
    const personJoined = !!taken?.some((id) => this.inputs.get(id)?.source === 'person')
    for (const id of took) this.inputs.delete(id)
    return by === null ? null : personJoined ? 'person' : by
  }

  private known(ids: readonly string[]): Input[] {
    return ids.flatMap((id) => this.inputs.get(id) ?? [])
  }

  private of(sessionId: string): string[] {
    return [...this.inputs].flatMap(([id, input]) => (input.sessionId === sessionId ? [id] : []))
  }
}
