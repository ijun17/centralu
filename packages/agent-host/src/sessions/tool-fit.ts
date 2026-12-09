import type { LaunchDemands } from '@cc/protocol'
import type { CreateSessionOpts } from '../adapters/contract.js'
import { rpcError } from '../kernel/rpc-error.js'

/**
 * What a session asks of its tool (`launchRefusal`'s demands), as its next launch will: the setting files its kind gets
 * (`LaunchInputs.settingFilesFor`). The one reading of a session for every path that puts a tool on it: a start or wake
 * (from the launch options themselves, `startFit`), a tool switch (#1562).
 */
export function sessionDemands(files: Pick<CreateSessionOpts, 'projectTrusted' | 'noSettingFiles'>): LaunchDemands {
  return {
    ...(files.projectTrusted === undefined ? {} : { projectTrusted: files.projectTrusted }),
    ...(files.noSettingFiles ? { noSettingFiles: true } : {}),
  }
}

/** The error a refused tool is answered with, wherever it was asked (`tool_unfit`; not worth retrying) */
export function unfitError(reason: string): Error {
  return rpcError(reason, 'refused', { retryable: false, data: { reason: 'tool_unfit' } })
}
