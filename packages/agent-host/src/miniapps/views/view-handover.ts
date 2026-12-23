import type { InlineViews } from './inline-views.js'
import type { OpenView, ViewHost } from './view-host.js'
import { parseJson } from '../../kernel/json.js'
import { asObj } from '../../kernel/json-value.js'

export const VIEW_HANDOVER_KEY = 'views.handover'

export const VIEW_HANDOVER_MAX_AGE_MS = 10 * 60_000

type HandedView = OpenView & { inline?: { sessionId: string; callId: string; tool: string } }

type HandoverRecord = { at: number; views: HandedView[] }

export type HandoverSettings = {
  appSetting(key: string): string | null
  setAppSetting(key: string, value: string): void
  deleteAppSetting(key: string): void
}

export function recordViewHandover(settings: HandoverSettings, views: ViewHost, inline: InlineViews | null, now = Date.now()): number {
  const open: HandedView[] = views.list().map((v) => {
    const owner = inline?.owner(v.id)
    return owner ? { ...v, inline: { sessionId: owner.sessionId, callId: owner.callId, tool: owner.tool } } : v
  })
  if (open.length === 0) {
    settings.deleteAppSetting(VIEW_HANDOVER_KEY)
    return 0
  }
  const record: HandoverRecord = { at: now, views: open }
  settings.setAppSetting(VIEW_HANDOVER_KEY, JSON.stringify(record))
  return open.length
}

export function restoreViewHandover(
  settings: HandoverSettings,
  views: ViewHost,
  inline: InlineViews | null,
  now = Date.now(),
): { restored: number; skipped: number } {
  const raw = settings.appSetting(VIEW_HANDOVER_KEY)
  if (raw === null) return { restored: 0, skipped: 0 }
  settings.deleteAppSetting(VIEW_HANDOVER_KEY)
  const record = asObj(parseJson(raw)) as Partial<HandoverRecord>
  const list = Array.isArray(record?.views) ? record.views : []
  const age = typeof record?.at === 'number' ? now - record.at : Number.NaN
  if (!(age >= 0 && age <= VIEW_HANDOVER_MAX_AGE_MS)) return { restored: 0, skipped: list.length }
  const opened = new Set(views.restore(list))
  for (const v of list) {
    if (typeof v !== 'object' || v === null || !opened.has(v.id)) continue
    const o = v.inline
    if (!o || typeof o.sessionId !== 'string' || typeof o.callId !== 'string' || typeof o.tool !== 'string') continue
    inline?.adopt({ sessionId: o.sessionId, callId: o.callId, ref: v.app, tool: o.tool, uri: v.uri, instanceId: v.id })
  }
  return { restored: opened.size, skipped: list.length - opened.size }
}
