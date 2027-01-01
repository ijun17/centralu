import { useEffect } from 'react'
import { isPlainEscape } from '../../app/keys.js'
import { evidenceProjectOf, useStore, type AppState } from '../../store/store.js'
import { isCovered, type CoveringLayers } from '../../store/layers.js'
import { Kbd } from '../../components/primitives.jsx'
import { Button } from '../../components/Button.jsx'
import { useFocusReturn } from '../../components/focusReturn.js'
import { lazyComponent } from '../../components/lazy.jsx'
import { NoGit } from './NoGit.jsx'

const CodeViewer = lazyComponent(() => import('../viewer/CodeViewer.jsx').then((m) => m.CodeViewer))
const GitPanel = lazyComponent(() => import('../git/GitPanel.jsx').then((m) => m.GitPanel))

const overlayProjectOf = (s: AppState): string | null =>
  s.overlay?.kind === 'viewer' && s.viewerProjectId ? s.viewerProjectId : evidenceProjectOf(s)

export const overlayCovers = (s: AppState): boolean => s.overlay !== null && !!overlayProjectOf(s)

export function Overlay() {
  const overlay = useStore((s) => s.overlay)
  useFocusReturn(overlay !== null)
  const close = useStore((s) => s.closeOverlay)
  const projectId = useStore(overlayProjectOf)
  const project = useStore((s) => s.projects[overlayProjectOf(s) ?? ''])
  const sessionId = useStore((s) => (s.overlay?.kind === 'viewer' && s.viewerProjectId ? s.viewerSessionId : null))

  useEffect(() => {
    if (!overlay) return
    const onKey = (e: KeyboardEvent) => {
      if (!isPlainEscape(e)) return
      if (!overlayTakesEscape(useStore.getState(), e.target)) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [overlay, close])

  if (!overlay || !projectId) return null

  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-surface-floor" data-testid="overlay">
      <header className="flex h-header shrink-0 items-center gap-2 border-b border-line-chrome bg-surface-side px-3">
        <span className="text-sm text-ink-muted">{overlay.kind === 'git' ? 'Git' : 'Files'}</span>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto flex items-center gap-1.5"
          onClick={close}
          data-testid="overlay-close"
        >
          <Kbd>esc</Kbd> Back to chat
        </Button>
      </header>
      {overlay.kind === 'viewer' ? (
        <CodeViewer key={project?.path} projectId={projectId} sessionId={sessionId} />
      ) : project && !project.git ? (
        <NoGit project={project} of={overlay.sub ?? 'changes'} />
      ) : (
        <GitPanel
          key={project?.path}
          projectId={projectId}
          initialPath={overlay.path}
          initialStaged={overlay.staged}
          initialSha={overlay.sha}
          initialSub={overlay.sub}
          pick={overlay.pick}
        />
      )}
    </div>
  )
}

export function overlayTakesEscape(st: CoveringLayers, target: EventTarget | null): boolean {
  if (isCovered(st, 'overlay')) return false
  const el = target as Element | null
  return !(el && typeof el.closest === 'function' && el.closest('[data-testid="evidence-panel"]'))
}
