import type { ToolSetupFailureReason } from '@cc/protocol'

export class SetupFailure extends Error {
  constructor(
    readonly reason: ToolSetupFailureReason,
    message: string,
  ) {
    super(message)
  }
}
