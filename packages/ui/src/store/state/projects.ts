import type {
  CommandRunInfo,
  SavedCommand,
  ProjectInfo,
  GitSource,
} from '@cc/protocol/client'

export type CommandRun = CommandRunInfo & {
  endedAt?: number
  stopped?: boolean
}

export type ProjectsSlice = {
  projects: Record<string, ProjectInfo>
  gitEpoch: Record<string, number>
  focusedProjectId: string | null
  commandRuns: Record<string, Record<string, CommandRun>>
  focusProject(id: string): void
  setWorktreeTrunk(projectId: string, baseBranch: string): Promise<void>
  choosingFolder: string | null
  setProjectFolder(projectId: string, path: string): Promise<void>
  addProject(path: string, machine?: string | null): Promise<ProjectInfo>
  createProject(name: string, parent?: string, machine?: string | null, source?: GitSource): Promise<ProjectInfo>
  refreshProjects(): Promise<void>
  trustAsk: string | null
  answerTrustAsk(trust: boolean): Promise<void>
  askTrust(projectId: string): void
  setProjectTrusted(projectId: string, trusted: boolean): Promise<void>
  deleteProject(projectId: string, deleteFiles: boolean): Promise<void>
  refreshProjectGit(projectId: string): void
  gitStage(projectId: string, paths: string[], unstage?: boolean): Promise<void>
  gitCommit(projectId: string, message: string): Promise<{ ok: boolean; message?: string; cancelled?: true }>
  gitCheckout: (projectId: string, branch: string) => Promise<{ ok: boolean; conflicts: string[]; message?: string }>
  setProjectCommands(projectId: string, commands: SavedCommand[]): Promise<void>
  saveWorktreeSetup: (projectId: string, setup: { command: string; copyFiles: string[] } | null) => Promise<void>
  loadCommandRuns(projectId: string): Promise<void>
  runCommand(projectId: string, command: string): Promise<void>
  stopCommand(projectId: string, command: string): Promise<void>
  watchProjectDirs(projectId: string, dirs: string[]): Promise<void>
  reorderProjects(orderedIds: string[]): Promise<void>
}
