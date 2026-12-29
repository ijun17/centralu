export const STOP_CONFIRM_MS = 10_000

export class StopWait {
  asks = 0
  late = true
  private bound: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly ms: number,
    private readonly lapsed: () => void,
  ) {}

  arm(): this {
    if (!this.late) return this
    this.late = false
    this.bound = setTimeout(() => {
      this.late = true
      this.lapsed()
    }, this.ms)
    this.bound.unref?.()
    return this
  }

  end(): void {
    clearTimeout(this.bound)
  }
}
