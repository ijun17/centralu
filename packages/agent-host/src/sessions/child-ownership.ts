/** What a turn's end says (`TurnWho`): `cut`, an update of Centralu cut the turn and Centralu continued it (#1966) */
export type TurnStarter = { cut?: true }

/**
 * Who owns a child session's work (#428): what a handoff gave away. A change with a
 * store mirror writes it here; a handoff's move of what only memory holds is `moveOwner`, the stored move `Store.moveChildren`
 */
export class ChildOwnership {
  /** Sessions whose running turn an update cut and Centralu continued (#1966): the turn's end carries it, once. Memory only */
  private readonly continuedCuts = new Set<string>()
  /** What a handoff gave away (#693): child session id -> the original and its heir. Live only */
  private readonly given = new Map<string, { from: string; to: string }>()
  readonly handedOver: ReadonlyMap<string, { from: string; to: string }> = this.given

  /** The turn ends: what its end says (`TurnStarter`), kept nowhere after */
  turnEnded(sessionId: string): TurnStarter {
    return this.continuedCuts.delete(sessionId) ? { cut: true } : {}
  }
  /** The turn running was cut by an update and continued (#1966): its end says so (`TurnStarter.cut`) */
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
   * Records the child sessions a handoff moved from `from` to `to` (#693, #738), in the order its note lists them: the original
   * learns what it no longer follows, and its next agent_session or ask_project about one says where it went. The caller has
   * already moved what is stored (`Store.moveChildren`) and the sessions' own `askedBy` and `parentSessionId`
   */
  moveOwner(from: string, to: string, sessions: readonly string[]): void {
    for (const id of sessions) this.given.set(id, { from, to })
  }
}
