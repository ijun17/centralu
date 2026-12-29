import type { FsEntry, FsResolvePurpose, NormalizedEvent, SessionInfo } from '@cc/protocol'
import { rpcError, sessionNotFound } from '../../kernel/rpc-error.js'
import {
  gitStatusFiles,
  gitOriginUrl,
  gitDiff,
  gitLog,
  gitCommitDetail,
  gitBranches,
  gitIgnoredEntries,
  isRepo,
  type GitIn,
} from '../../dev-services/git.js'
import { boundGit } from '../../dev-services/git-exec.js'
import { gitCheckout, gitStage, gitCommit, gitPush, GitWriteRuns } from '../../dev-services/git-write.js'
import {
  importFile,
  isFileIn,
  listDir,
  moveEntry,
  readTextFile,
  resolveEntry,
  resolveProjectFolder,
  resolveTarget,
} from '../../dev-services/fs.js'
import { DirWatchers, type WatchHolder } from '../../dev-services/watch.js'
import { invalidateFileIndex, filesEndingWith, searchFiles, type FileHit } from '../../dev-services/file-search.js'
import { attachCommitSessions } from '../../dev-services/git-attrib.js'
import { folderMissing, pathParts } from '../../dev-services/path-guard.js'
import type { Store } from '../../dev-services/store.js'

export type ProjectFilesHost = {
  rootOf(projectId: string | null): string
  trusted(projectId: string | null): boolean
  session(sessionId: string): Pick<SessionInfo, 'name' | 'projectId' | 'folder' | 'worktree'> | undefined
  readonly store: Pick<Store, 'sessions' | 'trash'>
  emit(e: NormalizedEvent): void
}

export type Workspace = {
  readonly git: GitIn
  files(rel: string): Promise<FsEntry[]>
  search(query: string, limit?: number): Promise<FileHit[]>
}

export class ProjectFiles {
  private readonly watchers = new DirWatchers((projectId, dirs) => this.host.emit({ type: 'fs_changed', projectId, dirs }))
  private readonly gitWrites = new GitWriteRuns()

  constructor(private readonly host: ProjectFilesHost) {}

  watchedDirCount(projectId: string): number {
    return this.watchers.watchedCount(projectId)
  }

  releaseWatchers<T>(projectId: string, during: () => Promise<T>): Promise<T> {
    return this.watchers.without(projectId, during)
  }

  forgetProject(projectId: string, root: string | undefined): void {
    this.watchers.drop(projectId)
    if (root) invalidateFileIndex(root)
  }

  close(): void {
    this.watchers.close()
  }

  workspace(projectId: string | null, folder = this.host.rootOf(projectId)): Workspace {
    const git = boundGit(folder, this.host.trusted(projectId))
    return { git, files: (rel) => listDir(git, rel), search: (query, limit) => searchFiles(git, query, limit) }
  }

  projectOrigin(projectId: string): Promise<string | null> {
    return gitOriginUrl(this.workspace(projectId).git)
  }

  async projectRemote(projectId: string): Promise<{ isRepo: boolean; origin: string | null }> {
    if (!(await isRepo(this.host.rootOf(projectId)))) return { isRepo: false, origin: null }
    return { isRepo: true, origin: await this.projectOrigin(projectId) }
  }

  gitStatusFiles(projectId: string) {
    return gitStatusFiles(this.workspace(projectId).git)
  }
  gitDiff(projectId: string, path: string, staged?: boolean) {
    return gitDiff(this.workspace(projectId).git, path, { staged })
  }
  async gitLog(projectId: string, limit?: number) {
    const commits = await gitLog(this.host.rootOf(projectId), limit)
    const trashed = this.host.store.trash.trashedIds()
    return attachCommitSessions(commits, this.host.store.sessions.commitSessions(projectId), (sid) =>
      this.host.session(sid)?.name ?? (trashed.has(sid) ? '(archived)' : undefined),
    )
  }
  gitCommitDetail(projectId: string, sha: string) {
    return gitCommitDetail(this.workspace(projectId).git, sha)
  }
  gitBranches(projectId: string) {
    return gitBranches(this.host.rootOf(projectId))
  }
  gitIgnoredEntries(projectId: string) {
    return gitIgnoredEntries(this.workspace(projectId).git)
  }
  gitCheckout(projectId: string, branch: string, dryRun?: boolean) {
    const { git } = this.workspace(projectId)
    return this.gitWrites.run(projectId, (signal) => gitCheckout(git, branch, { dryRun, signal }))
  }
  gitStage(projectId: string, paths: string[], unstage?: boolean) {
    const cwd = this.host.rootOf(projectId)
    return this.gitWrites.run(projectId, (signal) => gitStage(cwd, paths, unstage, signal))
  }
  gitCommit(projectId: string, message: string) {
    const cwd = this.host.rootOf(projectId)
    return this.gitWrites.run(projectId, (signal) => gitCommit(cwd, message, signal))
  }
  gitPush(projectId: string) {
    const cwd = this.host.rootOf(projectId)
    return this.gitWrites.run(projectId, (signal) => gitPush(cwd, signal))
  }
  gitCancel(projectId: string): { cancelled: boolean } {
    return { cancelled: this.gitWrites.cancel(projectId) }
  }

  listDir(projectId: string, path: string) {
    return this.workspace(projectId).files(path)
  }

  watchDirs(projectId: string, paths: readonly string[], holder?: WatchHolder): number {
    return this.watchers.setWatched(projectId, this.host.rootOf(projectId), paths, holder)
  }

  forgetWatchHolder(holder: WatchHolder): void {
    this.watchers.forgetHolder(holder)
  }
  async readTextFile(projectId: string, path: string, sessionId?: string) {
    return readTextFile(await this.folderOf(projectId, sessionId), path)
  }

  async filesExist(projectId: string, paths: readonly string[], sessionId?: string): Promise<{ exists: boolean[] }> {
    const folder = await this.folderOf(projectId, sessionId)
    const exists = await Promise.all(paths.map((p) => isFileIn(folder, p)))
    const missing = paths.filter((_, i) => !exists[i])
    if (missing.length === 0) return { exists }
    const hits = await filesEndingWith(this.workspace(projectId, folder).git, missing)
    const tails = await Promise.all(hits.map(async (paths) => (await Promise.all(paths.map((p) => isFileIn(folder, p)))).includes(true)))
    let next = 0
    return { exists: exists.map((found) => found || (tails[next++] ?? false)) }
  }

  async folderOf(projectId: string, sessionId: string | undefined): Promise<string> {
    if (sessionId === undefined) return this.host.rootOf(projectId)
    const m = this.host.session(sessionId)
    if (!m) throw sessionNotFound(sessionId)
    if (m.projectId !== projectId) throw rpcError(`Session ${sessionId} is not a session of this project`)
    return m.folder && (m.worktree || !(await folderMissing(m.folder))) ? m.folder : this.host.rootOf(projectId)
  }

  moveEntry(projectId: string, from: string, toDir: string) {
    return moveEntry(this.host.rootOf(projectId), from, toDir)
  }
  importFile(projectId: string, toDir: string, name: string, dataBase64: string) {
    return importFile(this.host.rootOf(projectId), toDir, name, Buffer.from(dataBase64, 'base64'))
  }
  async resolveFile(projectId: string, path: string, purpose?: FsResolvePurpose, sessionId?: string) {
    if (sessionId !== undefined && (purpose === 'trash' || purpose === 'project'))
      throw rpcError(`A session's folder is not resolved for ${purpose}`)
    if (sessionId !== undefined) return resolveTarget(await this.folderOf(projectId, sessionId), path)
    const root = this.host.rootOf(projectId)
    if (purpose === 'project' || (purpose === undefined && pathParts(root, path).length === 0)) return resolveProjectFolder(root)
    return purpose === 'trash' ? resolveEntry(root, path) : resolveTarget(root, path)
  }
}
