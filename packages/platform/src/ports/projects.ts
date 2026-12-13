import type {
  ProjectInfo,
  SavedCommand,
  GitSource,
} from '@cc/protocol/client'
import type { MachineRef } from './common.js'

export interface ProjectPort {
  reorder(orderedIds: string[]): Promise<ProjectInfo[]>
  add(path: string, machine?: MachineRef): Promise<ProjectInfo>
  create(name: string, parent?: string, machine?: MachineRef, source?: GitSource): Promise<ProjectInfo>
  createPreview(name: string, parent?: string, machine?: MachineRef, source?: GitSource): Promise<{ parent: string; path: string | null; error: string | null }>
  list(): Promise<ProjectInfo[]>
  gitStatus(projectId: string): Promise<ProjectInfo>
  remove(projectId: string): Promise<{ ok: true }>
  deleteOutlook(projectId: string): Promise<{ folder: 'stays' | 'may_move' | 'around_may_move' | 'unsure' }>
  setCommands(projectId: string, commands: SavedCommand[]): Promise<SavedCommand[]>
  setWorktreeSetup(projectId: string, setup: { command: string; copyFiles: string[] } | null): Promise<void>
  setTrusted(projectId: string, trusted: boolean): Promise<void>
  setWorktreeTrunk(projectId: string, baseBranch: string): Promise<void>
}
