import { isAssistantKind } from '@cc/protocol'
import type { LaunchDemands, SessionInfo } from '@cc/protocol'
import type { CreateSessionOpts } from '../adapters/contract.js'
import { rpcError } from '../kernel/rpc-error.js'

/**
 * What a session asks of its tool (`launchRefusal`'s demands), as its next launch will: the setting files its kind gets
 * (`LaunchInputs.settingFilesFor`), and whether it carries role text (the Assistant's lines; every other session has the
 * shared prompt alone). The one reading of a session for every path that puts a tool on it: a start or wake (from the
 * launch options themselves, `startFit`), a tool switch (#1562).
 */
export function sessionDemands(m: Pick<SessionInfo, 'kind'>, files: Pick<CreateSessionOpts, 'projectTrusted' | 'noSettingFiles'>): LaunchDemands {
  return {
    ...(files.projectTrusted === undefined ? {} : { projectTrusted: files.projectTrusted }),
    ...(files.noSettingFiles ? { noSettingFiles: true } : {}),
    roleText: isAssistantKind(m.kind),
  }
}

/** The error a refused tool is answered with, wherever it was asked (`tool_unfit`; not worth retrying) */
export function unfitError(reason: string): Error {
  return rpcError(reason, 'refused', { retryable: false, data: { reason: 'tool_unfit' } })
}
