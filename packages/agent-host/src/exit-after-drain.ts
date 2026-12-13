const EXIT_AFTER_OUTPUT_MS = 1000

export class ExitAfterDrain {
  private exitKnown = false
  private outputDrained = false
  private reported = false
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly report: () => void,
    private readonly capMs = EXIT_AFTER_OUTPUT_MS,
  ) {}

  exited(drained = false): void {
    if (this.reported) return
    this.exitKnown = true
    if (drained) this.outputDrained = true
    if (this.outputDrained) return this.fire()
    this.timer ??= setTimeout(() => this.fire(), this.capMs)
    this.timer.unref?.()
  }

  drained(): void {
    this.outputDrained = true
    if (this.exitKnown) this.fire()
  }

  cancel(): void {
    this.reported = true
    this.clear()
  }

  get done(): boolean {
    return this.reported
  }

  private fire(): void {
    if (this.reported) return
    this.reported = true
    this.clear()
    this.report()
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
