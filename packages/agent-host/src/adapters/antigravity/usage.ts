import { z } from 'zod'
import type { UsageSnapshot } from '@cc/protocol'
import { tryParseJson } from '../../kernel/json-value.js'

const Quota = z.object({
  command: z.object({
    data: z.object({
      groups: z.array(
        z.object({
          name: z.string().min(1),
          buckets: z.array(z.object({ name: z.string().min(1), window: z.string().optional(), remaining_fraction: z.number().min(0).max(1), reset_time: z.iso.datetime().optional() })),
        }),
      ),
    }),
  }),
})

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const isGemini = (group: string) => /^gemini\b/i.test(group)

export function agyUsageSnapshot(json: string): UsageSnapshot {
  const read = Quota.safeParse(tryParseJson(json))
  if (!read.success) throw new Error("Antigravity's usage answer has a form Centralu does not read")
  const { groups } = read.data.command.data
  const windows = [...groups]
    .sort((a, b) => Number(isGemini(b.name)) - Number(isGemini(a.name)))
    .flatMap((g) =>
      g.buckets.map((b) => {
        const label = b.name.replace(/\s+Limit(\s+Remaining)?$/, '')
        return { id: `${slug(g.name)}:${slug(label)}`, label, percent: Math.round((1 - b.remaining_fraction) * 1000) / 10, resetsAt: b.reset_time ?? null, scope: g.name, ...(isGemini(g.name) && b.window === 'weekly' ? { primary: true } : {}) }
      }),
    )
  return { plan: null, windows, daily: [] }
}
