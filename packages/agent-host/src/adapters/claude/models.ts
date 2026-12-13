import type { ModelOption } from '@cc/protocol'

export type ModelQuery = {
  supportedModels(): Promise<
    {
      value: string
      resolvedModel?: string
      displayName?: string
      description?: string
      supportsEffort?: boolean
      supportedEffortLevels?: string[]
    }[]
  >
}

export async function readClaudeModels(q: ModelQuery): Promise<ModelOption[]> {
  const rows = await q.supportedModels()
  return rows.map((m) => ({
    id: m.value,
    ...(m.resolvedModel ? { resolved: m.resolvedModel } : {}),
    label: m.displayName || m.value,
    description: m.description || undefined,
    efforts: m.supportsEffort ? (m.supportedEffortLevels ?? []) : [],
    defaultEffort: null,
    tiers: [],
  }))
}
