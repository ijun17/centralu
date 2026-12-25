import { receiptsInputs } from './tracked-input.js'

export const TURN_START_MS = 60_000

type CliMessage = { type?: string; subtype?: string; command_uuid?: unknown; claude_code_version?: unknown; capabilities?: unknown }

export class TurnStartWait {
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly written = new Set<string>()
  receipts: boolean

  constructor(private readonly lapsed: () => void, version: string | undefined) {
    this.receipts = receiptsInputs({ claude_code_version: version })
  }

  expect(): void {
    if (!this.receipts || this.timer) return
    this.timer = setTimeout(() => {
      this.stop()
      this.lapsed()
    }, TURN_START_MS)
    this.timer.unref?.()
  }

  wrote(id: string): void {
    if (this.timer) this.written.add(id)
  }

  saw(m: CliMessage): void {
    if (m.type === 'system' && m.subtype === 'init') {
      this.receipts = receiptsInputs(m)
      if (!this.receipts) this.stop()
    }
    if (m.type !== 'command_lifecycle' || typeof m.command_uuid !== 'string') return
    this.receipts = true
    if (this.written.has(m.command_uuid)) this.stop()
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.written.clear()
  }
}
