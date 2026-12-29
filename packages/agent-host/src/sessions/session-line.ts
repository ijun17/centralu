type Place = { readonly left: Promise<void>; stop(by?: string): void }

export type Turn<P> = {
  readonly prepared: Promise<P>
  missing(): Promise<unknown> | undefined
  stopped(by?: string): Error
}

export class SessionLine {
  private readonly lines = new Map<string, Place[]>()

  waits(sessionId: string): boolean {
    return this.lines.has(sessionId)
  }

  stop(sessionId: string, by?: string): boolean {
    const line = [...(this.lines.get(sessionId) ?? [])]
    for (const place of line) place.stop(by)
    return line.length > 0
  }

  take<P, T>(sessionId: string, turn: Turn<P>, handOver: (prepared: P) => T | Promise<T>): Promise<T> {
    const line = this.lines.get(sessionId) ?? []
    this.lines.set(sessionId, line)
    return new Promise<T>((resolve, reject) => {
      let left = () => {}
      const leave = () => {
        if (!line.includes(place)) return
        line.splice(line.indexOf(place), 1)
        if (line.length === 0) this.lines.delete(sessionId)
        left()
      }
      const place: Place = {
        left: new Promise((r) => (left = r)),
        stop: (by) => {
          leave()
          reject(turn.stopped(by))
        },
      }
      line.push(place)
      const waitsFor = () => (line.includes(place) ? turn.missing() ?? line[line.indexOf(place) - 1]?.left : undefined)
      const go = async () => {
        const prepared = await turn.prepared
        for (let going = waitsFor(); going; going = waitsFor()) await going
        if (line.includes(place)) resolve(handOver(prepared))
      }
      go().catch(reject).finally(leave)
    })
  }
}
