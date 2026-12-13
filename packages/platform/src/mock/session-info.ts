import type { ProjectInfo, SessionInfo } from '@cc/protocol/client'
import { HOST_DEFAULT_PRESET, sessionLiveDefaults } from '@cc/protocol/client'

export function mockSessionInfo(over: Pick<SessionInfo, 'id' | 'projectId' | 'tool' | 'name' | 'createdAt' | 'externalId'> & Partial<SessionInfo>): SessionInfo {
  return {
    kind: 'worker', autoNamed: false, state: 'idle', lastReadSeq: 0, lastSeq: 0, waitingSince: null, live: true,
    model: null, effort: null, verbosity: null, serviceTier: null, permissionPreset: HOST_DEFAULT_PRESET, importedFrom: null,
    worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
    ...sessionLiveDefaults(),
    ...over,
  }
}

export function mockProjectInfo(over: Pick<ProjectInfo, 'id' | 'path' | 'name' | 'defaultTool'> & Partial<ProjectInfo>): ProjectInfo {
  return {
    defaultModels: {}, commands: [], worktreeSetup: null, worktreeManager: null, trusted: false,
    git: { branch: 'main', changedFiles: 0, isRepo: true },
    ...over,
  }
}
