import type { LaunchDemands } from '@cc/protocol'
import type { CreateSessionOpts } from '../adapters/contract.js'
import { rpcError } from '../kernel/rpc-error.js'

export function sessionDemands(files: Pick<CreateSessionOpts, 'projectTrusted' | 'noSettingFiles'>): LaunchDemands {
  return {
    ...(files.projectTrusted === undefined ? {} : { projectTrusted: files.projectTrusted }),
    ...(files.noSettingFiles ? { noSettingFiles: true } : {}),
  }
}

export function unfitError(reason: string): Error {
  return rpcError(reason, 'refused', { retryable: false, data: { reason: 'tool_unfit' } })
}
