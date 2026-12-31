import { useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react'
import { usePlatform } from '../../app/PlatformProvider.js'
import { CloseIcon } from '../../components/icons.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { projectLabelOf } from '../../store/names.js'
import { useStore } from '../../store/store.js'
import { appendPath, isOsFileDrag, readDragPath } from '../files/dragPath.js'
import type { MiniappLinkDrop } from '../miniapp-frame/dragRelay.js'
import { appReachNotice, droppedApp } from './appReachNotice.js'
import { useCaretInsert } from './ComposerCard.jsx'
import { droppedText, isTextDrag } from './dragLink.js'
import type { FileAttach } from './FileAttach.jsx'

export type ComposerDrop = {
  accept: (dt: DataTransfer) => Promise<boolean>
  acceptAppLink: (drop: MiniappLinkDrop) => boolean
}

export function useComposerDrop({
  sessionId,
  inputRef,
  setText,
  takeFiles,
  onCaret,
  dropRef,
}: {
  sessionId: string
  inputRef: RefObject<HTMLTextAreaElement | null>
  setText: (next: (prev: string) => string) => void
  takeFiles: FileAttach['take'] | undefined
  onCaret?: (caret: number) => void
  dropRef: Ref<ComposerDrop> | undefined
}): { accept: ComposerDrop['accept']; notice: ReactNode; clearNotice: () => void; requestSelection: (next: { text: string; caret: number }) => void } {
  const { requestSelection, insertDropped } = useCaretInsert(inputRef, setText, onCaret)
  const platform = usePlatform()
  const [notice, setNotice] = useState<{ text: string; reason: string } | null>(null)
  const asked = useRef(0)
  const clearNotice = () => {
    asked.current++
    setNotice(null)
  }
  useLayoutEffect(clearNotice, [sessionId])

  const accept = async (dt: DataTransfer) => {
    const path = readDragPath(dt)
    if (path) {
      setText((prev) => {
        const next = appendPath(prev, path)
        requestSelection({ text: next, caret: next.length })
        return next
      })
      return true
    }
    const types = [...dt.types]
    if (isOsFileDrag(types)) return !!takeFiles && takeFiles(Array.from(dt.files))
    if (!isTextDrag(types)) return false
    const dropped = droppedText(dt.getData('text/uri-list'), dt.getData('text/plain'))
    if (!dropped) return false
    insertDropped(dropped)
    return true
  }

  const acceptAppLink = (drop: MiniappLinkDrop): boolean => {
    const dropped = droppedText(drop.uri, drop.text)
    if (!dropped) return false
    insertDropped(dropped)
    clearNotice()
    const ask = asked.current
    const { appId, projectId: appProject } = drop.from
    platform.miniapps.reach({ sessionId, appId, projectId: appProject }).then(
      (r) => {
        if (ask !== asked.current || r.reachable) return
        const s = useStore.getState()
        const project = (appProject && projectLabelOf(s.projects, appProject)) || 'another project'
        setNotice({ text: appReachNotice(r, droppedApp(s.externalApps, drop.from), project), reason: r.reason })
      },
      () => {},
    )
    return true
  }
  useImperativeHandle(dropRef, () => ({ accept, acceptAppLink }))

  return {
    accept,
    clearNotice,
    requestSelection,
    notice: notice && (
      <div className="flex items-start gap-2 px-3.5 pt-2.5 text-sm text-ink-muted" role="status" data-testid="composer-app-notice" data-reason={notice.reason}>
        <span className="min-w-0 flex-1">{notice.text}</span>
        <IconButton label="Dismiss" onClick={() => setNotice(null)} testId="composer-app-notice-dismiss" align="right" placement="top">
          <CloseIcon />
        </IconButton>
      </div>
    ),
  }
}
