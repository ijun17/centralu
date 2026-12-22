import { errorMessage, type ToolName } from '@cc/protocol'

export type UpdatedTool = { tool: ToolName; update?: () => Promise<string | null>; failed?: (why: string, installed: string | null) => Promise<void> }

export type CliUpdateRoundsDeps = {
  tools: () => UpdatedTool[]
  on: () => boolean
  ended: (tool: ToolName, why: string | null) => Promise<string | null>
}

export class CliUpdateRounds {
  private updating: { tool: ToolName; done: Promise<void> } | null = null

  constructor(private readonly deps: CliUpdateRoundsDeps) {}

  running(tool: ToolName): Promise<void> | null {
    return this.updating?.tool === tool ? this.updating.done : null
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
    const why = await update().catch(errorMessage)
    if (why) console.error(`[agent-versions] ${tool} was not updated: ${why}`)
    const installed = await this.deps.ended(tool, why)
    if (why && this.deps.on()) failed?.(why, installed).catch((e: unknown) => console.error(`[agent-versions] ${tool} was not handed over: ${errorMessage(e)}`))
  }
}
