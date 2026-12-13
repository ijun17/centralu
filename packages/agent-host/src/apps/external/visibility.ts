import type { Tool } from '@modelcontextprotocol/client'

export type Audience = 'model' | 'app'

const DEFAULT_VISIBILITY: readonly Audience[] = ['model', 'app']

export function visibilityOf(tool: Tool): { ok: true; visibility: Audience[] } | { ok: false; error: string } {
  const ui = (tool._meta as { ui?: unknown } | undefined)?.ui
  if (ui === undefined) return { ok: true, visibility: [...DEFAULT_VISIBILITY] }
  if (ui === null || typeof ui !== 'object') return { ok: false, error: `${tool.name}: _meta.ui must be an object` }
  const v = (ui as { visibility?: unknown }).visibility
  if (v === undefined) return { ok: true, visibility: [...DEFAULT_VISIBILITY] }
  if (!Array.isArray(v) || !v.every((x) => x === 'model' || x === 'app')) {
    return { ok: false, error: `${tool.name}: _meta.ui.visibility must be a list of "model" and "app" (got ${JSON.stringify(v)})` }
  }
  return { ok: true, visibility: [...new Set(v as Audience[])] }
}

export function resourceUriOf(tool: Tool): { uri: string | null; error: string | null } {
  const meta = tool._meta as { ui?: { resourceUri?: unknown }; 'ui/resourceUri'?: unknown } | undefined
  const raw = meta?.ui?.resourceUri ?? meta?.['ui/resourceUri']
  if (raw === undefined) return { uri: null, error: null }
  if (typeof raw !== 'string' || !raw.startsWith('ui://')) {
    return { uri: null, error: `${tool.name}: _meta.ui.resourceUri must be a ui:// URI (got ${JSON.stringify(raw)})` }
  }
  return { uri: raw, error: null }
}
