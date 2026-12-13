import type { ToolSetupFailureReason } from '@cc/protocol'

export class InstallFailure extends Error {
  constructor(
    readonly reason: ToolSetupFailureReason,
    message: string,
    readonly verifyUri?: string,
  ) {
    super(message)
  }
}
