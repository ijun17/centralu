import { errorMessage, type ToolName, type UsageSnapshot } from '@cc/protocol'
import { withTimeout } from '../timing.js'

export type LimitsRead = { answer: UsageSnapshot; at: number }

export type KeptForPoll = { read: LimitsRead } | { failure: string } | null

const LIMITS_READ_MS = 15_000

const resetSince = (at: number, answer: UsageSnapshot): boolean =>
  answer.windows.some((w) => w.resetsAt !== null && Date.parse(w.resetsAt) > at && Date.parse(w.resetsAt) <= Date.now())

export class LimitReads {
  private readonly kept = new Map<ToolName, LimitsRead>()
  private readonly failures = new Map<ToolName, { reason: string; at: number }>()
  readonly owed = new Set<ToolName>()
  private readonly running = new Map<ToolName, Promise<LimitsRead>>()

  constructor(private readonly recorded: (tool: ToolName, own: UsageSnapshot) => void) {}

  last(tool: ToolName): LimitsRead | undefined {
    return this.kept.get(tool)
  }

  forPoll(tool: ToolName): KeptForPoll {
    const failure = this.failures.get(tool)
    const read = this.kept.get(tool)
    if (read && resetSince(failure?.at ?? read.at, read.answer)) return null
    if (failure) return { failure: failure.reason }
    return read ? { read } : null
  }

  read(tool: ToolName, listUsage: () => Promise<UsageSnapshot>): Promise<LimitsRead> {
    const running = this.running.get(tool)
    if (running) return running
    this.owed.delete(tool)
    const answered = listUsage().then((answer) => {
      const fresh = { answer, at: Date.now() }
      this.kept.set(tool, fresh)
      this.failures.delete(tool)
      this.recorded(tool, answer)
      return fresh
    })
    const read = withTimeout(answered, LIMITS_READ_MS)
      .catch((err: unknown) => {
        this.failures.set(tool, { reason: errorMessage(err), at: Date.now() })
        throw err
      })
      .finally(() => this.running.delete(tool))
    this.running.set(tool, read)
    return read
  }
}
