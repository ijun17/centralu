import type { ProjectFiles } from './workspace/port.js'
import { basename } from 'node:path'
import type { NormalizedEvent, ProjectInfo, SavedCommand, SessionInfo, ToolName } from '@cc/protocol'
import { gitSummary } from '../dev-services/git.js'
import { gitValidBranchName } from '../dev-services/git-worktree.js'
import type { Store } from '../dev-services/store.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { HostApps } from '../apps/port.js'
import { assistantHome } from '../data-dir.js'
import { isPlace } from './places.js'

export type ProjectRegistryTexts = {
  untrusted(project: string | null, boundary: string, toAgent: boolean): string
}

export type ProjectRegistryHost = {
  readonly emit: (e: NormalizedEvent) => void
  readonly meta: ReadonlyMap<string, Readonly<SessionInfo>>
  writeSession: (m: Readonly<SessionInfo>, fields: Partial<SessionInfo>) => void
  readonly store: Store
} & {
  refreshLaunchSettings: (projectId?: string, trustChange?: boolean) => Promise<void>
  appSessionMoved: (sessionId: string, projectId: string) => void
  appNamesMoved: () => void
  firstTool: (preferred?: ToolName | null) => ToolName | null
  readonly registryTexts: ProjectRegistryTexts
  readonly worktreeRoot: string
  readonly merges: { checkMergedInBackground(projectId: string): void }
  userAppFolders: () => readonly string[]
}

export class ProjectRegistry {
  constructor(
    private readonly host: ProjectRegistryHost,
    private readonly apps: () => Pick<HostApps, 'atAdoptedFolder'>,
    private readonly files: () => Pick<ProjectFiles, 'workspace'>,
  ) {}

  projectRow(projectId: string | null | undefined): ReturnType<Store['projects']['listProjects']>[number] | undefined {
    return projectId ? this.host.store.projects.listProjects().find((p) => p.id === projectId) : undefined
  }

  requireProject(projectId: string): ReturnType<Store['projects']['listProjects']>[number] {
    const p = this.projectRow(projectId)
    if (!p) throw rpcError(`Project not found: ${projectId}`)
    return p
  }

  appRoots(): { id: string; path: string; trusted: boolean }[] {
    return this.host.store.projects.projectRoots().filter((p) => !isPlace(this.host, p))
  }

  projectTrusted(projectId: string | null): boolean {
    if (!projectId) return false
    return this.host.store.projects.projectRoots().some((p) => p.id === projectId && p.trusted)
  }

  trustGate(callerId: string | null, projectId: string | null, boundary: string): string | null {
    if (this.projectTrusted(projectId)) return null
    const name = this.projectRow(projectId)?.name ?? projectId
    return this.host.registryTexts.untrusted(name, boundary, callerId !== null)
  }

  cwdOf(projectId: string | null): string {
    if (projectId === null) return assistantHome()
    const p = this.requireProject(projectId)
    return p.path
  }

  async projectInfo(id: string, path: string, adopted = this.adoptedNow()): Promise<ProjectInfo> {
    const row = this.projectRow(id)
    const git = await gitSummary(this.files().workspace(id, path).git)
    const stored = row?.defaultTool
    const placeOf = this.host.store.projects.placeOf(id)
    return {
      id, path, name: basename(path), defaultTool: this.host.firstTool(stored),
      trusted: row?.trusted ?? false,
      defaultModels: this.host.store.projects.projectToolDefaults(id),
      commands: this.host.store.projects.projectCommands(id),
      worktreeSetup: this.host.store.projects.worktreeSetup(id),
      ...(adopted.projects.has(id) || this.apps().atAdoptedFolder(path, adopted.folders) ? { fromUserFolder: true } : {}),
      ...(placeOf ? { placeOf } : {}),
      worktreeManager: (() => {
        const trunk = this.host.store.projects.worktreeTrunk(id)
        return trunk ? { sessionId: this.host.store.projects.worktreeManager(id)?.sessionId ?? '', baseBranch: trunk } : null
      })(),
      git: git.isRepo ? git : null,
    }
  }

  setProjectCommands(projectId: string, commands: readonly SavedCommand[]): SavedCommand[] {
    this.requireProject(projectId)
    const clean = commands.flatMap((c): SavedCommand[] => {
      const command = c.command.trim()
      if (!command) return []
      const label = c.label?.trim()
      return [{ command, ...(label ? { label } : {}) }]
    })
    const was = JSON.stringify(this.host.store.projects.projectCommands(projectId))
    this.host.store.projects.setProjectCommands(projectId, clean)
    if (was !== JSON.stringify(clean)) this.host.emit({ type: 'projects_changed' })
    return clean
  }

  setWorktreeSetup(projectId: string, setup: { command: string; copyFiles: string[] } | null): void {
    this.requireProject(projectId)
    const clean = setup
      ? { command: setup.command.trim(), copyFiles: setup.copyFiles.map((f) => f.trim()).filter(Boolean) }
      : null
    const saved = clean && (clean.command || clean.copyFiles.length) ? clean : null
    const was = JSON.stringify(this.host.store.projects.worktreeSetup(projectId))
    this.host.store.projects.setWorktreeSetup(projectId, saved)
    if (was !== JSON.stringify(this.host.store.projects.worktreeSetup(projectId))) this.host.emit({ type: 'projects_changed' })
  }

  async reorderProjects(orderedIds: readonly string[]): Promise<ProjectInfo[]> {
    const known = this.host.store.projects.listProjects().map((p) => p.id)
    const rest = known.filter((id) => !orderedIds.includes(id))
    this.host.store.projects.setProjectOrder([...orderedIds.filter((id) => known.includes(id)), ...rest])
    return this.listProjects()
  }

  async listProjects(): Promise<ProjectInfo[]> {
    const adopted = this.adoptedNow()
    return Promise.all(this.host.store.projects.listProjects().map((p) => this.projectInfo(p.id, p.path, adopted)))
  }

  private adoptedNow(): { projects: Set<string>; folders: readonly string[] } {
    return { projects: new Set(Object.values(this.host.store.adoption.adopted()).map((r) => r.projectId)), folders: this.host.userAppFolders() }
  }

  async projectGitStatus(projectId: string): Promise<ProjectInfo> {
    const p = this.requireProject(projectId)
    this.host.merges.checkMergedInBackground(projectId)
    return this.projectInfo(p.id, p.path)
  }

  folderRoots(): string[] {
    return [...this.host.store.projects.listProjects().map((p) => p.path), this.host.worktreeRoot]
  }

  trunkOf(projectId: string): string | null {
    return this.host.store.projects.worktreeTrunk(projectId)
  }

  async setWorktreeTrunk(projectId: string, baseBranch: string): Promise<void> {
    this.requireProject(projectId)
    const branch = baseBranch.trim()
    if (!branch) throw rpcError('Pick the branch worktrees should fork from')
    if (!(await gitValidBranchName(branch))) throw rpcError(`Not a branch name: ${branch}`)
    this.host.store.projects.setWorktreeTrunk(projectId, branch)
    this.host.emit({ type: 'projects_changed' })
  }

  setProjectTrusted(projectId: string, trusted: boolean): Promise<void> {
    const was = this.projectRow(projectId)?.trusted
    if (!this.host.store.projects.setProjectTrusted(projectId, trusted)) {
      throw rpcError(`Project not found: ${projectId}`)
    }
    if (was !== trusted) this.host.emit({ type: 'projects_changed' })
    return this.host.refreshLaunchSettings(projectId, true)
  }

  sessionsMovedToProject(sessionIds: readonly string[], projectId: string): void {
    for (const id of sessionIds) {
      const m = this.host.meta.get(id)
      if (!m || m.projectId === projectId) continue
      this.host.writeSession(m, { projectId })
      this.host.appSessionMoved(id, projectId)
      this.host.emit({ type: 'session_created', sessionId: id, session: m })
    }
    this.host.appNamesMoved()
    if (!this.projectTrusted(projectId)) void this.host.refreshLaunchSettings(projectId, true)
  }
}
