export class StartGate {
  private next = 0

  constructor(
    private readonly gapMs: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  async turn(): Promise<void> {
    if (this.gapMs <= 0) return
    const t = this.now()
    const at = Math.max(t, this.next)
    this.next = at + this.gapMs
    if (at > t) await this.sleep(at - t)
  }
}
