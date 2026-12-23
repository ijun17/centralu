export type NativeOutcome = { supported: boolean; reason?: string }

export interface DesktopFilesPort {
  trash(projectId: string, relPath: string): Promise<NativeOutcome>
  trashProjectFolder(projectId: string): Promise<NativeOutcome>
  reveal(projectId: string, relPath: string, sessionId?: string): Promise<NativeOutcome>
  revealMessageImage(file: string): Promise<NativeOutcome>
  revealMessageFile(sessionId: string, path: string): Promise<NativeOutcome>
  removeReport(id: string): Promise<NativeOutcome>
  openReport(id: string): Promise<NativeOutcome>
  removeTheme(id: string): Promise<NativeOutcome>
  revealTheme(id: string): Promise<NativeOutcome>
}
