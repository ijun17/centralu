import { AGENT_DEPTH_MAX } from '@cc/protocol'
import { z } from 'zod'
import { trimmed } from '../../kernel/json-value.js'
import type { ApprovalRuleRow, LimitValue, RuleOwners, TrustTexts } from '../../projects/port.js'
import { awayLine } from './words.js'
import { shown } from '../../kernel/place-labels.js'
import { sessionLabel, projectLabel, projectShortId, shortId } from '../../kernel/session-ref.js'
import { rows } from './projects.js'
import type { UsageHistory, UsageHistoryRow } from '@cc/protocol'
import { trustFlow, command } from './command.js'
import type { ToolContext } from '../context.js'
import { DAY_MS, HOUR_MS } from '../../kernel/time-constants.js'

/*
 * Limits: on agents (how deep sessions start others), the standing approval rules, and the usage history a
 * pace is weighed against. Changing a limit waits for the person's card; removing a rule acts at once.
 */

export const LIMITS = [
  command('limits', {
    name: 'set_agent_limits',
    about: "Changes how many levels of sessions a project may have. Waits for the person's card.",
    asks: () => 'to change the limits on agents',
    args: z.object({
      // The first level and at least one below it, up to the deepest the setting allows
      levels: z.number().int().min(2).max(AGENT_DEPTH_MAX + 1).describe("2 to 4: a session the person starts is level 1, its children 2, and none starts a child past the last level."),
    }),
    // The setting is stored as the levels below the first, as the window sets it
    run: ({ levels }, ctx) => trustFlow({ action: 'set_limits', changes: { levels } }, ctx),
  }),
  command('limits', {
    name: 'list_approval_rules',
    about: 'Lists the approval rules: the standing "always allow" answers the person gave on cards, with what each allows and where.',
    args: z.object({ project: z.string().optional().describe("Only this project's rules: its name or id.") }),
    run: ({ project }, ctx) => trustFlow({ action: 'list_rules', ...(trimmed(project) ? { project: trimmed(project) } : {}) }, ctx),
  }),
  command('limits', {
    name: 'remove_approval_rule',
    about: 'Removes an approval rule, so that action asks again. Acts at once. No command adds a rule: only the person\'s "always" on a card does.',
    args: z.object({ id: z.number().int().describe('The id list_approval_rules gives.') }),
    run: ({ id }, ctx) => trustFlow({ action: 'remove_rule', id }, ctx),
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

/** One approval rule: what it answers, for whom, where and since when */
function ruleLine(r: ApprovalRuleRow, o: RuleOwners): string {
  const project = r.projectId ? o.all.projects.find((p) => p.id === r.projectId) : undefined
  const sessionName = r.sessionId ? o.sessions.get(r.sessionId) : undefined
  const owner = r.sessionId
    ? `the session ${sessionName !== undefined ? sessionLabel({ id: r.sessionId, name: sessionName }) : `(${shortId(r.sessionId)})`}`
    : project
      ? `the project ${projectLabel(project)}`
      : r.projectId
        ? `a project no longer registered (${projectShortId({ id: r.projectId })})`
        : 'nothing (it applies to no session)'
  const machine = r.machine ? ` on the linked machine ${shown(o.all.machines.get(r.machine) ?? r.machine)}` : ''
  const decision = r.decision === 'allow' || r.decision === 'deny' ? r.decision : shown(r.decision)
  return `- [${r.id}] ${decision} ${shown(r.matcher)} for ${owner}${machine}, since ${new Date(r.createdAt).toISOString().slice(0, 10)}`
}

/** The trust answers of the limits area: the approval rules and the limits on agents */
/** The limits by name, as the answers say them */
const LIMIT_NAMES: Record<LimitValue['key'], string> = { agentDepth: 'Levels of sessions in a project' }
const limitWords = (limits: readonly LimitValue[]): string => limits.map((l) => `${LIMIT_NAMES[l.key]} ${l.value}`).join('; ')

export const LIMIT_TRUST_TEXTS = {
  rules: ({ rules, owners, of }) => {
    const ofText = of === null ? '' : ` of ${shown(of)}`
    const away = awayLine(owners.all, 'the rules kept')
    if (!rules.length) return [`No approval rule${ofText}${away.length ? ' was listed' : ': every action that asks, asks'}.`, ...away].join('\n')
    return [
      `${rules.length} approval ${rules.length === 1 ? 'rule' : 'rules'}${ofText}, each a standing answer the person gave on a card (remove_approval_rule removes one; adding one is the person's own "always" on a card):`,
      ...rows(rules, (r) => ruleLine(r, owners)),
      ...away,
    ].join('\n')
  },
  noRule: (id) => `No approval rule has the id ${id}; list_approval_rules shows them.`,
  ruleRemoved: (rule, owners) => `Removed the approval rule ${ruleLine(rule, owners).slice(2)}. That action asks again from now on (a running session takes it at its next start).`,
  limitsAsAsked: (limits) => `The limits already are as asked: ${limitWords(limits)}. Nothing changed.`,
  limitsChanged: (limits) => `Changed: ${limitWords(limits)}. A session reads them when it starts or calls a tool.`,
} satisfies Partial<TrustTexts>

const num = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n))

/**
 * The Assistant's `usage_history` (docs/agent-host/usage.md "Usage over time"): the top keys by tokens with their cache hit rate and
 * rebuilds, then how each limit window moved. A few lines: it is read to pace work, so it stays short.
 */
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
