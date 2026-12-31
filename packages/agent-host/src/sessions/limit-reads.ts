import { errorMessage, type ToolName, type UsageSnapshot } from '@cc/protocol'
import { withTimeout } from '../timing.js'

export type LimitsRead = { answer: UsageSnapshot; at: number }

export type KeptForPoll = { read: LimitsRead } | { failure: string } | null

const LIMITS_READ_MS = 15_000

const resetSince = ({ answer, at }: LimitsRead): boolean =>
  answer.windows.some((w) => w.resetsAt !== null && Date.parse(w.resetsAt) > at && Date.parse(w.resetsAt) <= Date.now())

export class LimitReads {
  private readonly kept = new Map<ToolName, LimitsRead>()
  private readonly failures = new Map<ToolName, string>()
  private readonly running = new Map<ToolName, Promise<LimitsRead>>()

  constructor(private readonly recorded: (tool: ToolName, own: UsageSnapshot) => void) {}

  last(tool: ToolName): LimitsRead | undefined {
    return this.kept.get(tool)
  }

  forPoll(tool: ToolName): KeptForPoll {
    const failure = this.failures.get(tool)
    if (failure !== undefined) return { failure }
    const read = this.kept.get(tool)
    return read && !resetSince(read) ? { read } : null
  }

  read(tool: ToolName, listUsage: () => Promise<UsageSnapshot>): Promise<LimitsRead> {
    const running = this.running.get(tool)
    if (running) return running
    const read = withTimeout(listUsage(), LIMITS_READ_MS)
      .then(
        (answer) => {
          const fresh = { answer, at: Date.now() }
          this.kept.set(tool, fresh)
          this.failures.delete(tool)
          this.recorded(tool, answer)
          return fresh
        },
        (err: unknown) => {
          this.failures.set(tool, errorMessage(err))
          throw err
        },
      )
      .finally(() => this.running.delete(tool))
    this.running.set(tool, read)
    return read
  }
}
