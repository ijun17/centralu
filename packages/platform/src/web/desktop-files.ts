import type { DesktopFilesPort, NativeOutcome } from '../ports/index.js'
import type { RpcClient } from './rpc-client.js'

export type NativeFiles = {
  trash: (absPath: string) => Promise<void>
  reveal: (absPath: string) => Promise<void>
  openReport?: (folder: string) => Promise<void>
}

const NO_DESKTOP_TRASH = 'A browser has no trash — use the desktop app to delete files'
const NO_DESKTOP_REVEAL = 'A browser cannot open a file manager — use the desktop app'
const NO_DESKTOP_OPEN = 'A browser cannot open a file from this computer — use the desktop app'

type Located = Promise<{ path: string }>

async function onDesktop(action: ((path: string) => Promise<void>) | undefined, reason: string, locate: () => Located): Promise<NativeOutcome> {
  if (!action) return { supported: false, reason }
  await action((await locate()).path)
  return { supported: true }
}

export function desktopFiles(rpc: RpcClient, native?: NativeFiles): DesktopFilesPort {
  const trash = (locate: () => Located) => onDesktop(native?.trash, NO_DESKTOP_TRASH, locate)
  const reveal = (locate: () => Located) => onDesktop(native?.reveal, NO_DESKTOP_REVEAL, locate)
  return {
    trash: (projectId, path) => trash(() => rpc.call('fs.resolve', { projectId, path, purpose: 'trash' })),
    trashProjectFolder: (projectId) => trash(() => rpc.call('fs.resolve', { projectId, path: '.', purpose: 'project' })),
    reveal: (projectId, path, sessionId) =>
      reveal(() => rpc.call('fs.resolve', { projectId, path, purpose: 'reveal', ...(sessionId ? { sessionId } : {}) })),
    revealMessageImage: (path) => reveal(() => Promise.resolve({ path })),
    revealMessageFile: (sessionId, path) =>
      reveal(async () => {
        const found = await rpc.call('messages.resolveFile', { sessionId, path })
        if (!found.ok) throw new Error(found.message)
        return { path: found.file }
      }),
    removeReport: (id) => trash(() => rpc.call('reports.folder', { id })),
    openReport: (id) => onDesktop(native?.openReport, NO_DESKTOP_OPEN, () => rpc.call('reports.folder', { id })),
    removeTheme: (id) => trash(() => rpc.call('themes.resolve', { id })),
    revealTheme: (id) => reveal(() => rpc.call('themes.resolve', { id })),
  }
}
