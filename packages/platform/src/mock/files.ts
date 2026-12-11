import type { FsFile } from '../ports/index.js'
import { MemoryFs } from './memory-fs.js'

/** The `fs` port over MemoryFs, with the records tests read (reads, watches, trashed and revealed paths) */
export class FilesMock {
  /** Each `fs.exists` call, so a test can count the batches */
  readonly existsAsked: { projectId: string; paths: string[]; sessionId?: string }[] = []
  readonly fileOps: { op: 'read' | 'reveal'; projectId: string; path: string; sessionId?: string }[] = []
  /** A session's worktree files that differ from the project's, read first as the host does (#1209) */
  readonly sessionFiles = new Map<string, Record<string, string>>()
  readonly memoryFs = new MemoryFs()
  watchedDirs = new Map<string, string[]>()
  readonly trashed: string[] = []
  readonly trashedProjects: string[] = []
  readonly revealed: string[] = []
  readonly revealedImages: string[] = []
  readonly revealedMessageFiles: { sessionId: string; path: string }[] = []

  searchError: string | null = null

  readonly fs = {
    search: async (_projectId: string, query: string, limit = 20) => {
      if (this.searchError !== null) throw new Error(this.searchError)
      return this.memoryFs.search(query, limit)
    },
    listDir: async (_projectId: string, path: string) => this.memoryFs.listDir(path),
    // Only records the set; a test emits fs_changed itself
    watch: async (projectId: string, paths: string[]) => {
      this.watchedDirs.set(projectId, [...paths])
      return { watched: paths.length }
    },
    readFile: async (projectId: string, path: string, sessionId?: string): Promise<FsFile> => {
      this.fileOps.push({ op: 'read', projectId, path, ...(sessionId ? { sessionId } : {}) })
      const own = sessionId ? this.sessionFiles.get(sessionId)?.[path] : undefined
      if (own !== undefined) return { text: own, truncated: false, binary: false, bytes: own.length }
      return this.memoryFs.readFile(path)
    },
    // The host's order: the path as written, then as the tail of a file (`fs.exists`, #39)
    exists: async (projectId: string, paths: string[], sessionId?: string) => {
      this.existsAsked.push({ projectId, paths: [...paths], ...(sessionId ? { sessionId } : {}) })
      const own = sessionId ? Object.keys(this.sessionFiles.get(sessionId) ?? {}) : []
      const files = [...own, ...Object.keys(this.memoryFs.state.files)]
      return { exists: paths.map((p) => files.some((f) => f === p || f.endsWith(`/${p}`))) }
    },
    resolve: async (_projectId: string, path: string, _sessionId?: string) => this.memoryFs.resolve(path),
    move: async (_projectId: string, from: string, toDir: string) => this.memoryFs.move(from, toDir),
    importFile: async (_projectId: string, toDir: string, name: string, dataBase64: string) =>
      this.memoryFs.importFile(toDir, name, dataBase64),
    trash: async (_projectId: string, path: string) => {
      this.memoryFs.trash(path)
      this.trashed.push(path)
      return { supported: true }
    },
    trashProjectFolder: async (projectId: string) => {
      this.memoryFs.trash('.')
      this.trashedProjects.push(projectId)
      return { supported: true }
    },
    revealMessageImage: async (file: string) => {
      this.revealedImages.push(file)
      return { supported: true }
    },
    revealMessageFile: async (sessionId: string, path: string) => {
      this.revealedMessageFiles.push({ sessionId, path })
      return { supported: true }
    },
    reveal: async (projectId: string, path: string, sessionId?: string) => {
      this.memoryFs.requireInside(path)
      this.revealed.push(path)
      this.fileOps.push({ op: 'reveal', projectId, path, ...(sessionId ? { sessionId } : {}) })
      return { supported: true }
    },
  }
}
