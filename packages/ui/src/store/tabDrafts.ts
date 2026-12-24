import { Attachment, isRecord } from '@cc/protocol/client'
import type { Draft } from './state.js'
import { useStore } from './store.js'

const KEPT = 'cc-tab-drafts'

function draftOf(value: unknown): Draft | null {
  if (!isRecord(value) || typeof value.text !== 'string' || !Array.isArray(value.attachments)) return null
  return { text: value.text, attachments: value.attachments.flatMap((a) => Attachment.safeParse(a).data ?? []) }
}

function parsed(text: string | null): unknown {
  try {
    return JSON.parse(text ?? '{}')
  } catch {
    return {}
  }
}

function draftsOf(text: string | null): Record<string, Draft> {
  const kept = parsed(text)
  const drafts: Record<string, Draft> = {}
  for (const [id, value] of Object.entries(isRecord(kept) ? kept : {})) {
    const draft = draftOf(value)
    if (draft) drafts[id] = draft
  }
  return drafts
}

export function keepDraftsIn(tab: Storage): () => void {
  useStore.setState({ drafts: draftsOf(tab.getItem(KEPT)) })
  return useStore.subscribe((s, was) => {
    if (s.drafts === was.drafts) return
    const kept = Object.entries(s.drafts).map(([id, d]) => [id, { text: d.text, attachments: d.attachments.map(({ data: _, ...a }) => a) }])
    tab.setItem(KEPT, JSON.stringify(Object.fromEntries(kept)))
  })
}
