import { z } from 'zod'
import type { UsageWindow } from '@cc/protocol'
import type { HousekeepingRequest, HousekeepingTexts } from '../../sessions/housekeeping-flow.js'
import { shown } from '../../sessions/app-lookup.js'
import { plainQuoted } from '../../sessions/tool-answers.js'
import { call } from '../../call-shape.js'
import type { ToolContext } from '../context.js'
import { answered, command } from './command.js'

/*
 * Updates: Centralu's own, and the agent CLIs it runs (which are installed, which models they offer, moving idle
 * sessions onto a newer one). Never changes the person's automatic-update setting.
 */

const housekeeping = (req: HousekeepingRequest, ctx: ToolContext) => answered(ctx.ops.housekeeping?.(req, ctx.signal), 'This session cannot do this housekeeping.')

export const UPDATES = [
  command('updates', {
    name: 'update_centralu',
    about:
      "Checks for or installs a Centralu update, or applies the installed one (the window relaunches and the agent host restarts; running turns, yours too, go on once it is back). Never changes the person's automatic-update setting.",
    asks: (a) => `to ${a.action} the Centralu update`,
    args: z.object({ action: z.enum(['check', 'install', 'apply']) }),
    run: async ({ action }, ctx) => {
      const r = ctx.ops.updateCentralu ? await ctx.ops.updateCentralu(action, ctx.signal) : { ok: false, error: 'Update checks are unavailable' }
      if (action === 'apply') {
        if (!r.ok) return { text: `Centralu update was not applied: ${r.error ?? 'unavailable'}`, isError: true }
        const v = r.relaunched?.version
        return {
          text:
            `Centralu is relaunching${v ? ` into ${v}` : ' into the installed build'}. Running agents, this one included, keep going; ` +
            'the new window then moves the agent host to the new build by itself, and a Centralu tool call still running then may be stopped and need trying again.',
        }
      }
      if (!r.ok) return { text: `Centralu update did not start: ${r.error ?? 'unavailable'}`, isError: true }
      const s = r.status
      if (!s) return { text: 'Centralu update is unavailable.', isError: true }
      // The install answers once its target is settled (#645): up to date is a result here, not a failure
      const applies = `The person applies the installed build from Centralu, or ${call('centralu', 'update_centralu', { action: 'apply' })} does; their automatic-update setting was not changed.`
      // A check says what an install is doing or left (#2279), and that installing tries again (#2282): a check alone never does
      if (s.phase === 'failed') return { text: `Centralu update failed: ${(s.error ?? 'unknown error').replace(/\.$/, '')}. ${call('centralu', 'update_centralu', { action: 'install' })} tries again.` }
      if (s.phase === 'updating' || s.phase === 'waiting_for_npm') return { text: `Installing Centralu ${s.latest ?? ''}. ${applies}` }
      if (action === 'check') {
        // A release installed and waiting for a restart is not one to install again (#2130)
        if (s.phase === 'restart_required') return { text: `Centralu ${s.latest ?? ''} is installed and waits for a restart. ${applies}` }
        return { text: s.newer && s.latest ? `Centralu ${s.latest} is available.` : (s.error ?? 'Centralu is up to date.') }
      }
      if (s.phase === 'restart_required') return { text: `Centralu ${s.latest ?? ''} is installed. ${applies}` }
      if (s.newer && s.latest) return { text: `Centralu ${s.latest} is available, but the install did not start.`, isError: true }
      return { text: s.error ?? 'Centralu is up to date.' }
    },
  }),
  command('updates', {
    name: 'apply_agent_versions',
    about:
      'Restarts the idle sessions that run an older agent CLI than the one installed, on the installed one. A session that is busy, or said something within the last minute, is left as it is. Acts at once.',
    asks: () => 'to restart idle sessions on the installed agent CLI',
    args: z.object({}),
    run: (_a, ctx) => answered(ctx.ops.preferences?.({ action: 'apply_agent_versions' }, ctx.signal), 'This session cannot change preferences.'),
  }),
  command('updates', {
    name: 'agent_status',
    about: 'Says which agent CLIs are installed and logged in on this computer, with their plan and limits. Reads only.',
    args: z.object({ tool: z.string().optional().describe('Only this tool, as it is named here.') }),
    run: ({ tool }, ctx) => housekeeping({ action: 'agent_status', ...(tool?.trim() ? { tool: tool.trim() } : {}) }, ctx),
  }),
  command('updates', {
    name: 'agent_models',
    about: 'Lists the models an agent CLI offers, with the efforts each takes (the ids update_session_settings accepts). Reads only.',
    args: z.object({ tool: z.string().describe('The tool, as agent_status names it.') }),
    run: ({ tool }, ctx) => housekeeping({ action: 'agent_models', tool }, ctx),
  }),
]

const windowText = (w: UsageWindow): string =>
  `${plainQuoted(w.label, 80)}${w.scope ? ` (${plainQuoted(w.scope, 80)})` : ''}: ${Math.round(w.percent)}% used${w.resetsAt ? `, resets ${plainQuoted(w.resetsAt, 40)}` : ''}`

/** The housekeeping answers of the updates area: the agent CLIs and their models */
export const AGENT_HOUSEKEEPING_TEXTS = {
  noAgent: (only) => (only ? `No agent CLI called ${shown(only)} is known on this computer; agent_status without a tool lists them.` : 'No agent CLI is known on this computer.'),
  agentStatus: (rows) => {
    const out: string[] = []
    for (const { status: s, usage: u } of rows) {
      out.push(`- ${s.label} (${s.name}): ${s.installed ? 'installed' : 'not installed'}${s.installed ? (s.loggedIn ? ', logged in' : ', not logged in') : ''}; ${plainQuoted(s.detail, 200)}`)
      if (!u) continue
      if (!u.supported) out.push(`  Limits: not available${u.reason ? ` (${plainQuoted(u.reason, 200)})` : ''}`)
      else if (u.usage) {
        if (u.usage.plan) out.push(`  Plan: ${plainQuoted(u.usage.plan, 80)}`)
        for (const w of u.usage.windows) out.push(`  ${windowText(w)}`)
      }
      // The providers a tool signs in to (#2462), each with its windows, or why none
      for (const p of u.usage?.providers ?? []) out.push(`  ${plainQuoted(p.label, 80)}: ${p.reason ? plainQuoted(p.reason, 200) : p.windows.map(windowText).join('; ')}`)
    }
    return ['The agent CLIs on this computer:', ...out].join('\n')
  },
  toolMissing: 'Give tool: the agent CLI, as agent_status names it.',
  models: (name, r) => {
    if (!r.supported) return `${shown(name)} does not list its models${r.reason ? `: ${plainQuoted(r.reason, 200)}` : ''}.`
    if (!r.models.length) return `${shown(name)} lists no model.`
    const rows = r.models.slice(0, 40).map((m) => `- ${shown(m.id)}: ${plainQuoted(m.label, 80)}${m.efforts.length ? `; efforts ${m.efforts.map((e) => plainQuoted(e, 40)).join(', ')}` : ''}`)
    return [`The models ${shown(name)} offers (update_session_settings takes an id):`, ...rows, ...(r.models.length > 40 ? [`- and ${r.models.length - 40} more`] : [])].join('\n')
  },
} satisfies Partial<HousekeepingTexts>
