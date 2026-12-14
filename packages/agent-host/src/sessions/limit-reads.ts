import { errorMessage, type ToolName, type UsageSnapshot } from '@cc/protocol'
import { ownLimits, type LimitsAnswer } from '../adapters/contract.js'
import { withTimeout } from '../timing.js'
import { isFromTheFuture } from '../kernel/usage-clock.js'

export type LimitsRead = { answer: LimitsAnswer; at: number }

export type KeptForPoll = { read: LimitsRead } | { failure: string } | null

const LIMITS_READ_MS = 15_000

const FAILED_READ_KEPT_MS = 30 * 60_000

export class LimitReads {
  private readonly kept = new Map<ToolName, LimitsRead>()
  private readonly failures = new Map<ToolName, { reason: string; at: number }>()
  private readonly running = new Map<ToolName, Promise<LimitsRead>>()

  constructor(private readonly recorded: (tool: ToolName, own: UsageSnapshot) => void) {}

  last(tool: ToolName): LimitsRead | undefined {
    return this.kept.get(tool)
  }

  forPoll(tool: ToolName): KeptForPoll {
    const failed = this.failures.get(tool)
    if (failed) return !isFromTheFuture(failed.at, Date.now()) && Date.now() - failed.at < FAILED_READ_KEPT_MS ? { failure: failed.reason } : null
    const read = this.kept.get(tool)
    return read ? { read } : null
  }

  read(tool: ToolName, listUsage: () => Promise<LimitsAnswer>): Promise<LimitsRead> {
    const running = this.running.get(tool)
    if (running) return running
    const read = withTimeout(listUsage(), LIMITS_READ_MS)
      .then(
        (answer) => {
          const fresh = { answer, at: Date.now() }
          this.kept.set(tool, fresh)
          this.failures.delete(tool)
          const own = ownLimits(answer)
          if (own) this.recorded(tool, own)
          return fresh
        },
        (err: unknown) => {
          this.failures.set(tool, { reason: errorMessage(err), at: Date.now() })
          throw err
        },
      )
      .finally(() => this.running.delete(tool))
    this.running.set(tool, read)
    return read
  }
}
