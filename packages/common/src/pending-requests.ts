export type Answered<T = unknown> = { resolve: (v: T) => void; reject: (e: Error) => void }
type Waiting<T> = Answered<T> & { timer: ReturnType<typeof setTimeout> }

export class PendingRequests<T = unknown> {
  private readonly waiting = new Map<string, Waiting<T>>()

  wait(id: string | number, timeoutMs: number, timeout: string | (() => Error)): Promise<T> {
    return new Promise<T>((resolve, reject) => this.hold(id, timeoutMs, timeout, { resolve, reject }))
  }

  hold(id: string | number, timeoutMs: number, timeout: string | (() => Error), { resolve, reject }: Answered<T>): void {
    const key = String(id)
    const timer = setTimeout(() => {
      if (this.waiting.delete(key)) reject(typeof timeout === 'string' ? new Error(timeout) : timeout())
    }, timeoutMs)
    timer.unref?.()
    this.waiting.set(key, { resolve, reject, timer })
  }

  resolve(id: string | number, value: T): boolean {
    const w = this.take(id)
    w?.resolve(value)
    return !!w
  }

  reject(id: string | number, error: Error): boolean {
    const w = this.take(id)
    w?.reject(error)
    return !!w
  }

  rejectAll(error: Error): void {
    const all = [...this.waiting.values()]
    this.waiting.clear()
    for (const w of all) {
      clearTimeout(w.timer)
      w.reject(error)
    }
  }

  get size(): number {
    return this.waiting.size
  }

  private take(id: string | number): Waiting<T> | undefined {
    const key = String(id)
    const w = this.waiting.get(key)
    if (!w) return undefined
    this.waiting.delete(key)
    clearTimeout(w.timer)
    return w
  }
}
