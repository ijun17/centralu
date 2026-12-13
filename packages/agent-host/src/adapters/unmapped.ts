export class UnmappedTypes {
  private readonly seen = new Set<string>()

  constructor(
    private readonly tool: string,
    private readonly sessionId: string,
    private readonly known: ReadonlySet<string>,
  ) {}

  note(type: string): void {
    if (!type || this.known.has(type) || this.seen.has(type)) return
    this.seen.add(type)
    console.error(`[${this.tool}] ${this.sessionId.slice(0, 8)} unmapped message type: ${type}`)
  }
}
