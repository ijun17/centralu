import type { ModelOption } from '@cc/protocol'
import { homedir } from 'node:os'
import { withCodexClient } from './short-lived.js'
import { isUnknownMethod, UNSUPPORTED } from './history.js'

const MAX_PAGES = 20

export async function collectModels(
  fetchPage: (cursor: string | null) => Promise<{ data?: unknown; nextCursor?: unknown }>,
): Promise<ModelOption[]> {
  const out: ModelOption[] = []
  let cursor: string | null = null
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetchPage(cursor)
    out.push(...toModelOptions(res?.data))
    cursor = typeof res?.nextCursor === 'string' && res.nextCursor ? res.nextCursor : null
    if (!cursor) return out
  }
  throw new Error(`Too many models; read only ${MAX_PAGES} pages (list truncated)`)
}

export async function listCodexModels(command: string): Promise<ModelOption[]> {
  return withCodexClient({ cwd: homedir(), command }, async (client) => {
    return await collectModels(async (cursor) => {
      try {
        return await client.request<{ data?: unknown; nextCursor?: unknown }>(
          'model/list',
          cursor ? { cursor } : {},
        )
      } catch (err) {
        throw isUnknownMethod(err) ? new Error(UNSUPPORTED) : err
      }
    })
  })
}

export function toModelOptions(data: unknown): ModelOption[] {
  const rows = Array.isArray(data) ? data : []
  const out: ModelOption[] = []
  for (const r of rows) {
    const row = (r ?? {}) as Record<string, unknown>
    const id = typeof row.model === 'string' && row.model ? row.model : undefined
    if (!id) continue
    if (row.hidden === true) continue
    const efforts: string[] = []
    for (const e of Array.isArray(row.supportedReasoningEfforts) ? row.supportedReasoningEfforts : []) {
      const v = typeof e === 'string' ? e : ((e ?? {}) as { reasoningEffort?: unknown }).reasoningEffort
      if (typeof v === 'string' && v) efforts.push(v)
    }
    const tiers: { id: string; name: string; description: string }[] = []
    for (const t of Array.isArray(row.serviceTiers) ? row.serviceTiers : []) {
      const tier = (t ?? {}) as { id?: unknown; name?: unknown; description?: unknown }
      if (typeof tier.id === 'string' && tier.id) {
        tiers.push({
          id: tier.id,
          name: typeof tier.name === 'string' && tier.name ? tier.name : tier.id,
          description: typeof tier.description === 'string' ? tier.description : '',
        })
      }
    }
    out.push({
      id,
      label: typeof row.displayName === 'string' && row.displayName ? row.displayName : id,
      description: typeof row.description === 'string' && row.description ? row.description : undefined,
      efforts: [...new Set(efforts)],
      defaultEffort:
        typeof row.defaultReasoningEffort === 'string' && row.defaultReasoningEffort
          ? row.defaultReasoningEffort
          : null,
      tiers,
    })
  }
  return out
}
