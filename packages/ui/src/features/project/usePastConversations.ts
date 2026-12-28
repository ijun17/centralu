import { useEffect, useState } from 'react'
import type { ExternalSession } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'

export type PastState =
  | { status: 'loading' }
  | { status: 'ok'; sessions: ExternalSession[] }
  | { status: 'unsupported'; reason: string }

export function usePastConversations(projectId: string, tool: string) {
  const platform = usePlatform()
  const [resume, setResume] = useState<ExternalSession | null>(null)

  useEffect(() => setResume(null), [platform, projectId, tool])
  const listed = useLoad(() => (tool ? platform.agents.listExternalSessions({ projectId, tool }) : null), [platform, projectId, tool])
  const past: PastState =
    listed.error !== null
      ? { status: 'unsupported', reason: listed.error }
      : listed.data === undefined
        ? { status: 'loading' }
        : listed.data.supported
          ? { status: 'ok', sessions: listed.data.sessions }
          : { status: 'unsupported', reason: listed.data.reason ?? 'Could not list past conversations' }

  const step = (by: 1 | -1): void => {
    if (past.status !== 'ok') return
    const rows: (ExternalSession | null)[] = [null, ...past.sessions.filter((s) => !s.importedAs)]
    const at = rows.findIndex((r) => (r?.externalId ?? null) === (resume?.externalId ?? null))
    const next = rows[Math.min(Math.max(at + by, 0), rows.length - 1)]
    setResume(next ?? null)
  }

  return { past, resume, setResume, step }
}
