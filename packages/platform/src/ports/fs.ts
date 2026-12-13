import type {
  FsEntry,
  FsFile,
} from '@cc/protocol/client'

export interface FsPort {
  search(projectId: string, query: string, limit?: number): Promise<{ path: string; name: string }[]>
  listDir(projectId: string, relPath: string): Promise<FsEntry[]>
  watch(projectId: string, paths: string[]): Promise<{ watched: number }>
  readFile(projectId: string, relPath: string, sessionId?: string): Promise<FsFile>
  exists(projectId: string, relPaths: string[], sessionId?: string): Promise<{ exists: boolean[] }>
  resolve(projectId: string, relPath: string, sessionId?: string): Promise<{ path: string }>
  move(projectId: string, from: string, toDir: string): Promise<{ path: string; moved: boolean }>
  importFile(projectId: string, toDir: string, name: string, dataBase64: string): Promise<{ path: string }>
  trash(projectId: string, relPath: string): Promise<{ supported: boolean; reason?: string }>
  trashProjectFolder(projectId: string): Promise<{ supported: boolean; reason?: string }>
  reveal(projectId: string, relPath: string, sessionId?: string): Promise<{ supported: boolean; reason?: string }>
  revealMessageImage(file: string): Promise<{ supported: boolean; reason?: string }>
  revealMessageFile(sessionId: string, path: string): Promise<{ supported: boolean; reason?: string }>
}

export type { FsEntry, FsFile }
