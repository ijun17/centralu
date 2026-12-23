import { useCallback, type ClipboardEvent } from 'react'
import { useStore, type ChatAttachment } from '../../store/store.js'

export type FileAttach = {
  attachments: ChatAttachment[]
  uploading: number
  take: (files: readonly File[]) => Promise<boolean>
  remove: (index: number) => void
}

export function useFileAttach(
  sessionId: string,
  countedBy: string,
  attachments: ChatAttachment[],
  change: (next: (prev: ChatAttachment[]) => ChatAttachment[]) => void,
): FileAttach {
  const attachFile = useStore((s) => s.attachFile)
  const uploading = useStore((s) => s.uploading[countedBy] ?? 0)
  const take = useCallback(
    async (files: readonly File[]) => {
      let added = false
      for (const f of files) {
        const att = await attachFile(sessionId, f, countedBy)
        if (att) {
          change((prev) => [...prev, att])
          added = true
        }
      }
      return added
    },
    [attachFile, sessionId, countedBy, change],
  )
  const remove = useCallback((index: number) => change((prev) => prev.filter((_, j) => j !== index)), [change])
  return { attachments, uploading, take, remove }
}

export function pasteFiles(e: ClipboardEvent, take: FileAttach['take']): void {
  const files = Array.from(e.clipboardData.files)
  if (files.length === 0) return
  e.preventDefault()
  void take(files)
}
