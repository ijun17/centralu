import type { CacheBilling } from '../adapters/contract.js'

type CachePrices = { read: number; write5m: number; write1h: number }

function gptGeneration(model: string | null | undefined): number | null {
  const m = /gpt-(\d+)(?:\.(\d+))?/i.exec(model ?? '')
  return m ? Number(m[1]) + Number(m[2] ?? 0) / 100 : null
}

function cachePrices(billing: CacheBilling, model?: string | null): CachePrices {
  if (billing === 'anthropic') return { read: 0.1, write5m: 1.25, write1h: 2 }
  const generation = gptGeneration(model)
  if (generation === null || generation >= 5.06) return { read: /(^|[^a-z])sol([^a-z]|$)/i.test(model ?? '') ? 0.05 : 0.1, write5m: 1.25, write1h: 1.25 }
  return { read: 0.1, write5m: 1, write1h: 1 }
}

export type CacheTokens = {
  input: number
  read: number
  write: number
  write1h?: number
}

export function cacheCost(billing: CacheBilling | undefined, model: string | null | undefined, t: CacheTokens, reportsWrites: boolean): { read: number; write: number } {
  if (!billing) return { read: 0, write: 0 }
  const price = cachePrices(billing, model)
  const read = t.read * price.read
  if (!reportsWrites) return { read, write: t.input * price.write5m }
  const hour = Math.min(t.write, Math.max(0, t.write1h ?? 0))
  return { read, write: hour * price.write1h + (t.write - hour) * price.write5m }
}
