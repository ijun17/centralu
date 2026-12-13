export type TurnStarter = { cut?: true }

export class ChildOwnership {
  private readonly continuedCuts = new Set<string>()
  private readonly given = new Map<string, { from: string; to: string }>()
  readonly handedOver: ReadonlyMap<string, { from: string; to: string }> = this.given

  turnEnded(sessionId: string): TurnStarter {
    return this.continuedCuts.delete(sessionId) ? { cut: true } : {}
  }
  noteContinuedCut(sessionId: string): void {
    this.continuedCuts.add(sessionId)
  }
  dropContinuedCut(sessionId: string): void {
    this.continuedCuts.delete(sessionId)
  }

  forgetHandedOver(sessionId: string): void {
    for (const [id, h] of [...this.given]) if (id === sessionId || h.from === sessionId || h.to === sessionId) this.given.delete(id)
  }

  moveOwner(from: string, to: string, sessions: readonly string[]): void {
    for (const id of sessions) this.given.set(id, { from, to })
  }
}
