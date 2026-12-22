import { errorMessage, type ToolName } from '@cc/protocol'
import { HOUR_MS } from '../kernel/time-constants.js'
import { raceTimeout } from '../timing.js'

const START_WAITS_MS = 2 * 60 * 1000

export type UpdatedTool = { tool: ToolName; update?: () => Promise<string | null>; failed?: (why: string, installed: string | null) => Promise<void> }

export type CliUpdateRoundsDeps = {
  tools: () => UpdatedTool[]
  on: () => boolean
  ended: (tool: ToolName, why: string | null) => Promise<string | null>
}

export class CliUpdateRounds {
  private updating: { tool: ToolName; done: Promise<void> } | null = null
  private readonly waitedOut = new Set<ToolName>()

  constructor(private readonly deps: CliUpdateRoundsDeps) {}

  async ended(tool: ToolName, leftRunning: () => Promise<void>): Promise<void> {
    if (this.waitedOut.has(tool)) return
    const update = this.updating?.tool === tool ? this.updating.done : leftRunning()
    const inTime = await raceTimeout(update.then(() => true), START_WAITS_MS, false).catch(() => true)
    if (!inTime) this.waitedOut.add(tool)
  }

  async run(): Promise<void> {
    if (this.updating) return
    try {
      for (const { tool, update, failed } of this.deps.tools()) {
        if (!update) continue
        if (!this.deps.on()) return
        const done = this.updateOne(tool, update, failed)
        this.updating = { tool, done }
        await done
      }
    } finally {
      this.updating = null
    }
  }

  private async updateOne(tool: ToolName, update: () => Promise<string | null>, failed: UpdatedTool['failed']): Promise<void> {
    const why = await raceTimeout(update(), HOUR_MS, 'its update was still running after an hour').catch(errorMessage)
    this.waitedOut.delete(tool)
    if (why) console.error(`[agent-versions] ${tool} was not updated: ${why}`)
    const installed = await this.deps.ended(tool, why)
    if (why && this.deps.on()) failed?.(why, installed).catch((e: unknown) => console.error(`[agent-versions] ${tool} was not handed over: ${errorMessage(e)}`))
  }
}
