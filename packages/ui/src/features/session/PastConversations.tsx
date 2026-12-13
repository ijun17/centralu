import { useEffect, useRef, useState } from 'react'
import { errorMessage, type ExternalSession, type ToolName } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import type { Platform } from '@cc/platform/ports'
import { RelativeAge } from '../../components/RelativeAge.jsx'
import { SkeletonLines } from '../../components/Skeleton.jsx'

export function PastConversations({
  sessionId,
  projectId,
  tool,
  tools,
}: {
  sessionId: string
  projectId: string
  tool: string
  tools: readonly ToolName[]
}) {
  const platform = useStore((s) => s.platform)
  const createSession = useStore((s) => s.createSession)
  const focusSession = useStore((s) => s.focusSession)
  const askComposerFocus = useStore((s) => s.askComposerFocus)
  const setToast = useStore((s) => s.setToast)
  const [busy, setBusy] = useState<string | null>(null)
  const lists = useListsByTool(platform, projectId, tools)
  const listed = lists.get(tool)
  if (listed === undefined) return <PastSkeleton />
  const sessions = listed?.supported ? listed.sessions : []
  if (sessions.length === 0) return null

  const discardEmpty = () =>
    void platform?.agents
      .setStarred(sessionId, false)
      .then(() => platform.agents.deleteSession(sessionId))
      .catch(() => {})

  const pick = async (s: ExternalSession) => {
    if (busy) return
    if (s.importedAs) {
      focusSession(s.importedAs)
      askComposerFocus(s.importedAs)
      discardEmpty()
      return
    }
    setBusy(s.externalId)
    try {
      const created = await createSession(projectId, {
        tool,
        resumeExternalId: s.externalId,
        importHistory: true,
      })
      askComposerFocus(created.id)
      discardEmpty()
    } catch (e) {
      setToast(`Could not load that conversation: ${errorMessage(e)}`)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="mt-5 w-full" data-testid="past-conversations">
      <p className="mb-2 text-center text-xs text-ink-faint">Or continue a past conversation</p>
      <div className="max-h-72 divide-y divide-line overflow-y-auto rounded-bubble border border-line bg-surface-raised">
        {sessions.map((s) => (
          <button
            key={s.externalId}
            type="button"
            disabled={busy !== null}
            onClick={() => void pick(s)}
            data-testid={`past-conversation-${s.externalId}`}
            className="flex w-full flex-col gap-0.5 px-4 py-2.5 text-left text-ink-muted transition-colors hover:bg-surface-hover/40 hover:text-ink disabled:opacity-50"
          >
            <span className="truncate text-sm leading-tight">
              {busy === s.externalId ? 'Loading…' : s.title}
            </span>
            <span className="readout truncate text-2xs text-ink-faint">
              last <RelativeAge when={s.updatedAt} />
              {s.branch && ` · ${s.branch}`}
              {s.importedAs && ' · Already open · click to jump'}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

type Listed = Awaited<ReturnType<Platform['agents']['listExternalSessions']>>

const NONE: ReadonlyMap<ToolName, Listed | null> = new Map()

function useListsByTool(platform: Platform | null, projectId: string, tools: readonly ToolName[]): ReadonlyMap<ToolName, Listed | null> {
  type Subject = { platform: Platform | null; projectId: string }
  const [lists, setLists] = useState<Subject & { byTool: ReadonlyMap<ToolName, Listed | null> }>({ platform: null, projectId, byTool: NONE })
  const asked = useRef<Subject & { tools: Set<ToolName> }>({ platform: null, projectId, tools: new Set() })
  const key = tools.join('\n')
  useEffect(() => {
    if (!platform) return
    if (asked.current.platform !== platform || asked.current.projectId !== projectId) asked.current = { platform, projectId, tools: new Set() }
    const mark = asked.current
    for (const t of key.split('\n')) {
      if (mark.tools.has(t)) continue
      mark.tools.add(t)
      void platform.agents
        .listExternalSessions(projectId, t)
        .catch(() => {
          mark.tools.delete(t)
          return null
        })
        .then((l) => {
          if (asked.current !== mark) return
          setLists((cur) => ({
            platform,
            projectId,
            byTool: new Map(cur.platform === platform && cur.projectId === projectId ? cur.byTool : NONE).set(t, l),
          }))
        })
    }
  }, [platform, projectId, key])
  return lists.platform === platform && lists.projectId === projectId ? lists.byTool : NONE
}

function PastSkeleton() {
  return (
    <div className="mt-5 w-full" data-testid="past-conversations-loading">
      <p className="mb-2 text-center text-xs text-ink-faint">Or continue a past conversation</p>
      <div className="divide-y divide-line rounded-bubble border border-line bg-surface-raised">
        {[0, 1, 2].map((i) => (
          <SkeletonLines key={i} lines={2} className="px-4 py-2.5" label="Looking for past conversations" />
        ))}
      </div>
    </div>
  )
}
