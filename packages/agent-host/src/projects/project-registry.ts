import type { ProjectFiles } from './workspace/port.js'
import { basename } from 'node:path'
import type { NormalizedEvent, ProjectInfo, SavedCommand, SessionInfo, ToolName } from '@cc/protocol'
import { gitSummary } from '../dev-services/git.js'
import { gitValidBranchName } from '../dev-services/git-worktree.js'
import type { Store } from '../dev-services/store.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { HostApps } from '../apps/port.js'
import { assistantHome } from '../data-dir.js'

/** The project-trust gate's refusal, which the MCP module words (`REGISTRY_TEXTS`, tools/project-texts.ts) */
export type ProjectRegistryTexts = {
  /** The refusal of `boundary` in an untrusted project; `toAgent`: a session asked, not the person */
  untrusted(project: string | null, boundary: string, toAgent: boolean): string
}

/**
 * What the project registry reaches of the sessions (#1143), the core's members (`SessionCore`) as its own shape: the
 * core's port closes a cycle through launch-records. The sessions module builds it (sessions/module-hosts.ts),
 * so each is read when used, never kept.
 */
export type ProjectRegistryHost = {
  readonly emit: (e: NormalizedEvent) => void
  readonly meta: ReadonlyMap<string, Readonly<SessionInfo>>
  writeSession: (m: Readonly<SessionInfo>, fields: Partial<SessionInfo>) => void
  readonly store: Store
} & {
  /** `LaunchRecords.refreshLaunchSettings`, typed here: launch-records.ts imports back into this file */
  refreshLaunchSettings: (projectId?: string, trustChange?: boolean) => Promise<void>
  /** A live session's app attachment follows its move (`SessionAppsHub.sessionMoved`), typed here: the projects module does not import apps */
  appSessionMoved: (sessionId: string, projectId: string) => void
  /** The names sessions saw apps under, and what they attached, read again after a move (#1141, #1205) */
  appNamesMoved: () => void
  /** `ToolRegistry.firstTool`, typed here: tool-registry.ts imports back into this file */
  firstTool: (preferred?: ToolName | null) => ToolName | null
  readonly registryTexts: ProjectRegistryTexts
  /** Root under which worktrees are created, one of "our own folders" (`folderRoots`) */
  readonly worktreeRoot: string
  /** Merge detection (#69, merge-checks.ts), started without waiting for it */
  readonly merges: { checkMergedInBackground(projectId: string): void }
  /** The folders of the user folder that were registered as projects in place (#1141), for the mark on `ProjectInfo` (#1301); none without the app runtime */
  userAppFolders: () => readonly string[]
}

/**
 * The registered projects as the sessions module and its modules read them: a project's row, folder and trust, its
 * `ProjectInfo`, and the settings the person keeps on it (saved commands, worktree setup and trunk, sidebar order).
 * What it reaches of the sessions is `ProjectRegistryHost`.
 */
export class ProjectRegistry {
  constructor(
    private readonly host: ProjectRegistryHost,
    /** Apps' rule on a folder of the user folder registered in place (#1141) */
    private readonly apps: () => Pick<HostApps, 'atAdoptedFolder'>,
    /** This module's files, read when used: they are made over the registry */
    private readonly files: () => Pick<ProjectFiles, 'workspace'>,
  ) {}

  /** A registered project's row, read now (trust and paths change under a running host) */
  projectRow(projectId: string | null | undefined): ReturnType<Store['projects']['listProjects']>[number] | undefined {
    return projectId ? this.host.store.projects.listProjects().find((p) => p.id === projectId) : undefined
  }

  /** A registered project's row, or `Project not found` */
  requireProject(projectId: string): ReturnType<Store['projects']['listProjects']>[number] {
    const p = this.projectRow(projectId)
    if (!p) throw rpcError(`Project not found: ${projectId}`)
    return p
  }

  /**
   * Is this project trusted (decision 3, #92) — passed to the adapter when launching a session. False
   * if the project does not exist.
   *
   * Read fresh from the store on every call, the same as the app runtime — holding a cached copy
   * would keep answering "yes" even after trust was turned off.
   */
  projectTrusted(projectId: string | null): boolean {
    if (!projectId) return false
    return this.host.store.projects.projectRoots().some((p) => p.id === projectId && p.trusted)
  }

  /**
   * The project-trust gate (#2159, #2643): null when the project is trusted, else the one refusal, whatever the caller's
   * preset. `boundary` names what is refused. A null caller is the person.
   */
  trustGate(callerId: string | null, projectId: string | null, boundary: string): string | null {
    if (this.projectTrusted(projectId)) return null
    const name = this.projectRow(projectId)?.name ?? projectId
    return this.host.registryTexts.untrusted(name, boundary, callerId !== null)
  }

  /**
   * A project's working directory. **The Assistant (projectId=null) uses a neutral location.**
   *
   * Placing it inside a project would have it touching the same files as that project's sessions —
   * creating with our own hands exactly the concurrent-session conflict FR-2 warns about. The
   * assistant has no hands of its own: sessions do the work, and the Assistant instructs and reads.
   */
  cwdOf(projectId: string | null): string {
    if (projectId === null) return assistantHome()
    const p = this.requireProject(projectId)
    return p.path
  }

  async projectInfo(id: string, path: string, adopted = this.adoptedNow()): Promise<ProjectInfo> {
    /*
     * **Reads the stored value.** a hardcoded 'claude' would leave the DB's default_tool column unread, and with nothing
     * writing to it either, nobody would notice.
     */
    const row = this.projectRow(id)
    const git = await gitSummary(this.files().workspace(id, path).git)
    const stored = row?.defaultTool
    const placeOf = this.host.store.projects.placeOf(id)
    return {
      id, path, name: basename(path), defaultTool: this.host.firstTool(stored),
      // Trust (M4, decision 3) — reads the same column as the app runtime. The trust toggle on screen shows
      // this value
      trusted: row?.trusted ?? false,
      // Default model/effort per tool (#107) — read separately since it is JSON, like commands and
      // worktreeSetup
      defaultModels: this.host.store.projects.projectToolDefaults(id),
      // Saved shell commands ride along with the project so the Run menu never has a
      // "loading" state to distinguish from an empty one (issue #44)
      commands: this.host.store.projects.projectCommands(id),
      // Worktree provisioning (#69) rides along too — a new session window prefills it without a separate
      // fetch
      worktreeSetup: this.host.store.projects.worktreeSetup(id),
      // A folder of the user folder registered in place (#1141), or a project added again at one: deleting the project moves the
      // folder to app-trash/ (#1204, #1301)
      ...(adopted.projects.has(id) || this.apps().atAdoptedFolder(path, adopted.folders) ? { fromUserFolder: true } : {}),
      // A place a linked hub made (#2677): which of its projects, for the hub to draw it inside that one
      ...(placeOf ? { placeOf } : {}),
      // Manager slot and trunk (#76). Treated as absent if the pointed-to session does not exist or
      // is archived — so the screen never navigates to a ghost slot, this side (which knows about
      // sessions) does the check
      /*
       * The trunk, in the shape the window has read since #76. The session is the former manager's, or empty: the
       * manager was folded into ordinary sessions (#561 part 3), and the window reads only `baseBranch`
       */
      worktreeManager: (() => {
        const trunk = this.host.store.projects.worktreeTrunk(id)
        return trunk ? { sessionId: this.host.store.projects.worktreeManager(id)?.sessionId ?? '', baseBranch: trunk } : null
      })(),
      git: git.isRepo ? git : null,
    }
  }

  /**
   * Replace this project's saved shell commands (issue #44).
   *
   * Blank entries are dropped here rather than trusted to the caller: a row that runs
   * nothing when clicked is worse than no row, and this is the one place every edit —
   * from any client — has to pass through.
   *
   * Nothing else is inspected. These are the user's own commands and go to their own
   * shell; the approval machinery exists for what an agent proposes, and running these
   * through it would put a permission prompt in front of what the person just typed.
   */
  setProjectCommands(projectId: string, commands: readonly SavedCommand[]): SavedCommand[] {
    this.requireProject(projectId)
    // Drop empty commands, and turn an empty alias into no alias — the label is display-only, so all it needs
    // is normalizing
    const clean = commands.flatMap((c): SavedCommand[] => {
      const command = c.command.trim()
      if (!command) return []
      const label = c.label?.trim()
      return [{ command, ...(label ? { label } : {}) }]
    })
    const was = JSON.stringify(this.host.store.projects.projectCommands(projectId))
    this.host.store.projects.setProjectCommands(projectId, clean)
    // The Run menu of every other window reads the project's commands (#719)
    if (was !== JSON.stringify(clean)) this.host.emit({ type: 'projects_changed' })
    return clean
  }

  /** Worktree provisioning settings (#69) — saved by the new session window's worktree section */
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

  /**
   * Sidebar order (the person sets it by dragging).
   *
   * Anything missing from the received list is **left at the end, as-is** — something that was off
   * screen should never jump to the front just because an order was saved once.
   */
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

  /** The projects the user folder's apps became, and their folders, read once for a list (#1301) */
  private adoptedNow(): { projects: Set<string>; folders: readonly string[] } {
    return { projects: new Set(Object.values(this.host.store.adoption.adopted()).map((r) => r.projectId)), folders: this.host.userAppFolders() }
  }

  /**
   * One project, re-measured (issue #41).
   *
   * The caller is a refresh loop — the sidebar count is re-read every time a turn ends —
   * so this has to cost **one** `git status`. Answering it by calling `listProjects` and
   * discarding all but one row would run a status per registered project on every turn,
   * which is exactly the quiet cost that keeps this out of the hot path.
   */
  async projectGitStatus(projectId: string): Promise<ProjectInfo> {
    const p = this.requireProject(projectId)
    /*
     * Merge detection (#69) piggybacks here — the UI's call is debounced to fire whenever a turn
     * ends, which happens to be the same rhythm as "something just moved". A merge done in a
     * terminal is caught on the next refresh too. It does not block the response: the badge flows
     * separately as an event.
     */
    this.host.merges.checkMergedInBackground(projectId)
    return this.projectInfo(p.id, p.path)
  }

  /**
   * "Our own folders" — the search scope used when hunting for stray processes (strays.ts).
   *
   * Project directories plus the worktree root. Why the worktree root is included separately:
   * everything under it is **a folder the app itself created**, so anything running there is by
   * definition our own business, and it can still exist even after the project is removed from the list.
   */
  folderRoots(): string[] {
    return [...this.host.store.projects.listProjects().map((p) => p.path), this.host.worktreeRoot]
  }

  /** This project's trunk branch (#76): the one chosen for the former worktree manager's slot, still read from its row (#561
   * part 3). null if none was set — HEAD is then used as the baseline */
  trunkOf(projectId: string): string | null {
    return this.host.store.projects.worktreeTrunk(projectId)
  }

  /** Sets the project's worktree trunk (`worktrees.setTrunk`, #76; the worktree manager's dialog chose it before #561 part 3) */
  async setWorktreeTrunk(projectId: string, baseBranch: string): Promise<void> {
    this.requireProject(projectId)
    const branch = baseBranch.trim()
    if (!branch) throw rpcError('Pick the branch worktrees should fork from')
    if (!(await gitValidBranchName(branch))) throw rpcError(`Not a branch name: ${branch}`)
    this.host.store.projects.setWorktreeTrunk(projectId, branch)
    this.host.emit({ type: 'projects_changed' })
  }

  /**
   * Project trust (M4 A-2). The app runtime reads it from the store, so the RPC layer tells it to rescan. Trust decides which
   * setting files a session reads, which a live process keeps (#663): the flag is in the launch-settings fingerprint, so a change
   * restarts the project's sessions as any launch-settings change does (#656), idle ones now, one in a turn at its end. The flag
   * is written before this returns; the promise settles when the idle restarts are done.
   */
  setProjectTrusted(projectId: string, trusted: boolean): Promise<void> {
    const was = this.projectRow(projectId)?.trusted
    if (!this.host.store.projects.setProjectTrusted(projectId, trusted)) {
      throw rpcError(`Project not found: ${projectId}`)
    }
    // Every window re-reads the project: the trust mark, the ⋯ menu and the project's apps follow the host (#719)
    if (was !== trusted) this.host.emit({ type: 'projects_changed' })
    return this.host.refreshLaunchSettings(projectId, true)
  }

  /**
   * Sessions the store moved into a project behind the sessions module's back (#1141: a user-folder app's sessions, when its
   * folder became a project in place, after the sessions module loaded them). The loaded rows follow, and each window hears
   * the session again (`session_created`, which a window applies to a session it already holds when the project
   * differs). A live handle's attachment is moved as well, so a session that outlived the move (kept across a host
   * swap) is still given its own app.
   */
  sessionsMovedToProject(sessionIds: readonly string[], projectId: string): void {
    for (const id of sessionIds) {
      const m = this.host.meta.get(id)
      if (!m || m.projectId === projectId) continue
      this.host.writeSession(m, { projectId })
      // A live handle's app attachment follows too (a session kept running across a swap): it gets its own app again at once
      this.host.appSessionMoved(id, projectId)
      this.host.emit({ type: 'session_created', sessionId: id, session: m })
    }
    this.host.appNamesMoved()
  }
}
