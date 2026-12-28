import { AGENT_DEPTH_MAX } from '@cc/protocol'
import { z } from 'zod'
import type { LimitValue, TrustTexts } from '../../projects/port.js'
import type { UsageHistory, UsageHistoryRow } from '@cc/protocol'
import { flowAnswer, command } from './command.js'
import type { ToolContext } from '../context.js'
import { DAY_MS, HOUR_MS } from '../../kernel/time-constants.js'

export const LIMITS = [
  command('limits', {
    name: 'set_agent_limits',
    about: "Changes how many levels of sessions a project may have. The person approves a card first.",
    asks: () => 'to change the limits on agents',
    args: z.object({
      levels: z.number().int().min(2).max(AGENT_DEPTH_MAX + 1).describe("2 to 4: a session the person starts is level 1, its children 2, and none starts a child past the last level."),
    }),
    run: ({ levels }, ctx) => flowAnswer(ctx.trust.setLimits(ctx.sessionId, { levels }, ctx.signal)),
  }),
  command('limits', {
    name: 'usage_history',
    about: 'Tokens and cache hit rate per session, project, model or tool over the last days, and where the limit windows stood. Counts only, on this computer.',
    args: z.object({
      days: z.number().optional().describe('How many days back (7 by default, 90 at most).'),
      by: z.enum(['session', 'project', 'model', 'tool']).optional().describe('What to group by (session by default).'),
    }),
    run: async (args, ctx) => {
      const days = Math.min(90, Math.max(1, Math.round(args.days !== undefined && Number.isFinite(args.days) ? args.days : 7)))
      const now = Date.now()
      const history = ctx.usage.historyFor({ from: new Date(now - days * DAY_MS).toISOString(), to: new Date(now + HOUR_MS).toISOString(), groupBy: 'day', by: args.by ?? 'session' })
      return { text: usageHistoryText(history, days, ctx.usage) }
    },
  }),
]

const LIMIT_NAMES: Record<LimitValue['key'], string> = { agentDepth: 'Levels of sessions in a project' }
const limitWords = (limits: readonly LimitValue[]): string => limits.map((l) => `${LIMIT_NAMES[l.key]} ${l.value}`).join('; ')

export const LIMIT_TRUST_TEXTS = {
  limitsAsAsked: (limits) => `The limits already are as asked: ${limitWords(limits)}. Nothing changed.`,
  limitsChanged: (limits) => `Changed: ${limitWords(limits)}. A session reads them when it starts or calls a tool.`,
} satisfies Partial<TrustTexts>

const num = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n))

export function usageHistoryText(h: UsageHistory, days: number, sums: Pick<ToolContext['usage'], 'addRow' | 'tokensOf'>): string {
  const total = new Map<string, { name: string; row: UsageHistoryRow }>()
  for (const r of h.rows) {
    const t = total.get(r.key)
    if (!t) total.set(r.key, { name: r.name, row: { ...r, rebuildCauses: { ...r.rebuildCauses } } })
    else sums.addRow(t.row, r)
  }
  const lines = [`Usage over the last ${days} day${days === 1 ? '' : 's'} on this computer, by ${h.by}:`]
  const top = [...total.values()].sort((a, b) => sums.tokensOf(b.row) - sums.tokensOf(a.row)).slice(0, 15)
  if (top.length === 0) lines.push('No requests recorded in this range.')
  for (const { name, row: r } of top) {
    const input = r.inputTokens + r.cacheReadTokens + r.cacheCreationTokens
    const hit = input > 0 ? `${Math.round((r.cacheReadTokens / input) * 100)}%` : '–'
    lines.push(`- ${name}: ${num(sums.tokensOf(r))} tokens (in ${num(r.inputTokens)}, cache read ${num(r.cacheReadTokens)}, cache write ${num(r.cacheCreationTokens)}, out ${r.outputTokens > 0 ? num(r.outputTokens) : 'n/a'}), cache hit ${hit}, ${r.requests} requests, ${r.rebuilds} rebuilds`)
  }
  if (h.recordedSince) lines.push(`Recorded since ${h.recordedSince.slice(0, 16).replace('T', ' ')} UTC.`)
  for (const s of h.readings) {
    const first = s.points[0]
    const last = s.points[s.points.length - 1]
    if (!first || !last) continue
    lines.push(`Limit ${s.tool} ${s.label}${s.scope ? ` (${s.scope})` : ''}: ${first.percent}% → ${last.percent}% over ${s.points.length} readings${last.resetsAt ? `, resets ${last.resetsAt.slice(0, 16).replace('T', ' ')} UTC` : ''}`)
  }
  return lines.join('\n')
}
