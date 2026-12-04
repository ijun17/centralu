import { AGENT_DEPTH_MAX } from '@cc/protocol'
import { z } from 'zod'
import { trimmed } from '../../json-value.js'
import type { ApprovalRuleRow, RuleOwners, TrustRequest, TrustTexts } from '../../sessions/trust-flow.js'
import { awayLine, shown } from '../../sessions/app-lookup.js'
import { label, projectLabel as projectRef, projectShortId, shortId } from '../../session-ref.js'
import { rows } from './projects.js'
import { usageHistoryText } from '../../sessions/usage-history.js'
import type { ToolContext } from '../context.js'
import { answered, command } from './command.js'

/*
 * Limits: on agents (how deep sessions start others), the standing approval rules, and the usage history a
 * pace is weighed against. Changing a limit waits for the person's card; removing a rule acts at once.
 */

const trust = (req: TrustRequest, ctx: ToolContext) => answered(ctx.ops.trust?.(req, ctx.signal), 'This session cannot change trust.')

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
    run: ({ levels }, ctx) => trust({ action: 'set_limits', changes: { agentDepth: levels - 1 } }, ctx),
  }),
  command('limits', {
    name: 'list_approval_rules',
    about: 'Lists the approval rules: the standing "always allow" answers the person gave on cards, with what each allows and where.',
    args: z.object({ project: z.string().optional().describe("Only this project's rules: its name or id.") }),
    run: ({ project }, ctx) => trust({ action: 'list_rules', ...(trimmed(project) ? { project: trimmed(project) } : {}) }, ctx),
  }),
  command('limits', {
    name: 'remove_approval_rule',
    about: 'Removes an approval rule, so that action asks again. Acts at once. No command adds a rule: only the person\'s "always" on a card does.',
    asks: (a) => `to remove approval rule ${a.id}`,
    args: z.object({ id: z.number().int().describe('The id list_approval_rules gives.') }),
    run: ({ id }, ctx) => trust({ action: 'remove_rule', id }, ctx),
  }),
  command('limits', {
    name: 'usage_history',
    about: 'Tokens and cache hit rate per session, project, model or tool over the last days, and where the limit windows stood. Counts only, on this computer.',
    args: z.object({
      days: z.number().optional().describe('How many days back (7 by default, 90 at most).'),
      by: z.enum(['session', 'project', 'model', 'tool']).optional().describe('What to group by (session by default).'),
    }),
    run: async (args, ctx) => {
      if (!ctx.ops.usageHistory) return { text: 'This session cannot read the usage history.', isError: true }
      const days = Math.min(90, Math.max(1, Math.round(args.days !== undefined && Number.isFinite(args.days) ? args.days : 7)))
      return { text: usageHistoryText(await ctx.ops.usageHistory({ days, by: args.by ?? 'session' }), days) }
    },
  }),
]

/** One approval rule: what it answers, for whom, where and since when */
function ruleLine(r: ApprovalRuleRow, o: RuleOwners): string {
  const project = r.projectId ? o.all.projects.find((p) => p.id === r.projectId) : undefined
  const sessionName = r.sessionId ? o.sessions.get(r.sessionId) : undefined
  const owner = r.sessionId
    ? `the session ${sessionName !== undefined ? label({ id: r.sessionId, name: sessionName }) : `(${shortId(r.sessionId)})`}`
    : project
      ? `the project ${projectRef(project)}`
      : r.projectId
        ? `a project no longer registered (${projectShortId({ id: r.projectId })})`
        : 'nothing (it applies to no session)'
  const machine = r.machine ? ` on the linked machine ${shown(o.all.machines.get(r.machine) ?? r.machine)}` : ''
  const decision = r.decision === 'allow' || r.decision === 'deny' ? r.decision : shown(r.decision)
  return `- [${r.id}] ${decision} ${shown(r.matcher)} for ${owner}${machine}, since ${new Date(r.createdAt).toISOString().slice(0, 10)}`
}

/** The trust answers of the limits area: the approval rules and the limits on agents */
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
  limitsAsAsked: (limits) => `The limits already are as asked: ${limits.map((l) => `${l.name} ${l.value}`).join('; ')}. Nothing changed.`,
  limitsMoved: (names) => `${names.join(' and ')} changed while the card stood, so the card's "from" is not what is set and nothing was changed. Ask again to show the person the limits as they are now.`,
  limitsChanged: (limits) => `Changed: ${limits.map((l) => `${l.name} ${l.value}`).join('; ')}. A session reads them when it starts or calls a tool.`,
} satisfies Partial<TrustTexts>
