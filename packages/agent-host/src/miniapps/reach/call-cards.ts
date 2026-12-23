export const CALL_JOIN_WAIT_MS = 5_000
const NOTED_KEEP_MS = 60_000
const NOTED_MAX = 64

type Noted = { callId: string; server: string; tool: string; args: string; at: number }
type Waiter = { server: string; tool: string; args: string; resolve: (callId: string | null) => void; timer: NodeJS.Timeout }

export class CallCards {
  private noted: Noted[] = []
  private waiters: Waiter[] = []
  private closed = false

  constructor(private readonly waitMs: number) {}

  note(callId: string, server: string, tool: string, args: unknown): void {
    const key = argsKey(args)
    const waiter = this.waiters.find((x) => x.server === server && x.tool === tool && x.args === key)
    if (waiter) {
      this.waiters = this.waiters.filter((x) => x !== waiter)
      clearTimeout(waiter.timer)
      waiter.resolve(callId)
      return
    }
    this.pruneNoted()
    this.noted.push({ callId, server, tool, args: key, at: Date.now() })
    if (this.noted.length > NOTED_MAX) this.noted.shift()
  }

  ended(callId: string): void {
    this.noted = this.noted.filter((n) => n.callId !== callId)
  }

  join(server: string, tool: string, args: Record<string, unknown>, explicit?: string): Promise<string | null> {
    if (explicit) {
      this.ended(explicit)
      return Promise.resolve(explicit)
    }
    const key = argsKey(args)
    this.pruneNoted()
    const match = this.noted.find((n) => n.server === server && n.tool === tool && n.args === key)
    if (match) {
      this.noted = this.noted.filter((n) => n !== match)
      return Promise.resolve(match.callId)
    }
    if (this.closed) return Promise.resolve(null)
    return new Promise((resolve) => {
      const waiter: Waiter = {
        server,
        tool,
        args: key,
        resolve,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((x) => x !== waiter)
          resolve(null)
        }, this.waitMs),
      }
      waiter.timer.unref?.()
      this.waiters.push(waiter)
    })
  }

  close(): void {
    this.closed = true
    this.noted = []
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer)
      w.resolve(null)
    }
  }

  private pruneNoted(): void {
    const cutoff = Date.now() - NOTED_KEEP_MS
    this.noted = this.noted.filter((n) => n.at >= cutoff)
  }
}

function argsKey(args: unknown): string {
  if (typeof args !== 'string') return stable(args ?? {})
  let parsed: unknown
  try {
    parsed = JSON.parse(args)
  } catch {
    return args
  }
  return stable(parsed ?? {})
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.entries(v)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`)
      .join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}
