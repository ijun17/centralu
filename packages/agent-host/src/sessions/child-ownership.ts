/** What a turn's end says (`TurnWho`): `cut`, an update of Centralu cut the turn and Centralu continued it (#1966) */
export type TurnStarter = { cut?: true }

/** Who owns a child session's work (#428), in memory: what a handoff gave away, and a turn an update cut */
export class ChildOwnership {
  private readonly continuedCuts = new Set<string>()
  /** Child session id -> the original and its heir (#693) */
  private readonly given = new Map<string, { from: string; to: string }>()
  readonly handedOver: ReadonlyMap<string, { from: string; to: string }> = this.given

  turnEnded(sessionId: string): TurnStarter {
    return this.continuedCuts.delete(sessionId) ? { cut: true } : {}
  }
  noteContinuedCut(sessionId: string): void {
    this.continuedCuts.add(sessionId)
  }
  /** The Continue did not go in after all: the turn's end is a stopped turn's, not a continued one's */
  dropContinuedCut(sessionId: string): void {
    this.continuedCuts.delete(sessionId)
  }

  forgetHandedOver(sessionId: string): void {
    for (const [id, h] of [...this.given]) if (id === sessionId || h.from === sessionId || h.to === sessionId) this.given.delete(id)
  }

  /**
   * The child sessions a handoff moved from `from` to `to` (#693, #738): the original's next agent_session or ask_project
   * about one says where it went. What is stored moved already (`Store.moveChildren`)
   */
  moveOwner(from: string, to: string, sessions: readonly string[]): void {
    for (const id of sessions) this.given.set(id, { from, to })
  }
}
