import { AGENT_DEPTH_MAX } from '@cc/protocol'
import { z } from 'zod'
import { trimmed } from '../../json-value.js'
import type { TrustRequest } from '../../sessions/trust-flow.js'
import { usageHistoryText } from '../../sessions/usage-history.js'
import type { ToolContext } from '../context.js'
import { answered, command } from './command.js'

/*
 * Limits: on agents (how many run, how deep sessions start others), the standing approval rules, and the usage history a
 * pace is weighed against. Changing a limit waits for the person's card; removing a rule acts at once.
 */

const trust = (req: TrustRequest, ctx: ToolContext) => answered(ctx.ops.trust?.(req, ctx.signal), 'This session cannot change trust.')

export const LIMITS = [
  command('limits', {
    name: 'set_agent_limits',
    about: "Changes the limits on agents: running agents per project, and how many levels of sessions a project may have. Waits for the person's card.",
    args: z.object({
      agentCeiling: z.union([z.number().int().min(0), z.literal('preset')]).optional().describe('0 is unlimited; "preset" uses the preset\'s own.'),
      // The first level and at least one below it, up to the deepest the setting allows
      levels: z.number().int().min(2).max(AGENT_DEPTH_MAX + 1).optional().describe("2 to 4: a session the person starts is level 1, its children 2, and none starts a child past the last level."),
    }),
    // The setting is stored as the levels below the first, as the window sets it
    run: ({ agentCeiling, levels }, ctx) => trust({ action: 'set_limits', changes: { ...(agentCeiling !== undefined ? { agentCeiling } : {}), ...(levels !== undefined ? { agentDepth: levels - 1 } : {}) } }, ctx),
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
