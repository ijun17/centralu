import { declare, type Declaration } from '../rpc/declare.js'
import type { MachinesPort } from '../machines/port.js'
import { switchedOn, applyAsks } from '../transport/method-rights.js'
import { HUB, fields, each, id } from '../links/routes.js'
import { RpcMethods } from '@cc/protocol'
import { rpcError } from '../kernel/rpc-error.js'
import type { AgentVersionService } from './agent-versions.js'
import type { UpdateApplyBroker } from './update-apply.js'
import type { UpdateService } from './updates.js'

/** The RPC methods of updates (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/**
 * What the handlers reach: the agent versions, the update service and an agent's apply, and the links that follow this hub's
 * version (the services of rpc/whole-host.ts `RpcServices` it names; that file takes the assembly, which builds this module)
 */
type UpdatesContext = {
  agentVersions?: AgentVersionService
  updates?: UpdateService
  updateApply?: Pick<UpdateApplyBroker, 'answer' | 'report'>
  machines?: Pick<MachinesPort, 'followHub'>
}

const requireAgentVersions = (agentVersions: UpdatesContext['agentVersions']): AgentVersionService => {
  if (!agentVersions) throw rpcError('Agent version checks are unavailable')
  return agentVersions
}

const requireUpdates = (updates: UpdatesContext['updates']): UpdateService => {
  if (!updates) throw rpcError('Update checks are unavailable')
  return updates
}

export const DECLARATIONS: readonly Declaration<UpdatesContext>[] = [
  declare('agents.versions', {
    rights: 'everyday',
    route: { kind: 'machine' },
    raw: true,
    handler: async (p: unknown, { agentVersions }) => requireAgentVersions(agentVersions).check(RpcMethods['agents.versions'].params.parse(p).force),
  }),
  declare('agents.setAutoApplyVersions', {
    rights: 'everyday',
    route: { kind: 'machine' },
    raw: true,
    handler: async (p: unknown, { agentVersions }) => requireAgentVersions(agentVersions).setAutoApply(RpcMethods['agents.setAutoApplyVersions'].params.parse(p).enabled),
  }),
  declare('agents.applyVersions', {
    rights: 'everyday',
    route: { kind: 'machine', result: fields({ restarted: each(id), busy: each(id) }) },
    raw: true,
    handler: async (p: unknown, { agentVersions }) => requireAgentVersions(agentVersions).applyNow({ keepQuiet: RpcMethods['agents.applyVersions'].params.parse(p).keepQuiet === true }),
  }),
  declare('updates.status', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { updates }) => requireUpdates(updates).check(RpcMethods['updates.status'].params.parse(p).force),
  }),
  declare('updates.setAuto', {
    rights: { asks: switchedOn('enabled'), when: 'it turns automatic updates on' },
    route: HUB,
    raw: true,
    handler: async (p: unknown, { updates }) => requireUpdates(updates).setAuto(RpcMethods['updates.setAuto'].params.parse(p).enabled),
  }),
  declare('updates.setAutoApply', {
    rights: { asks: switchedOn('enabled'), when: 'it turns automatic applying on' },
    route: HUB,
    handler: async (p, { updates, machines }) => {
      const enabled = p.enabled
      const status = requireUpdates(updates).setAutoApply(enabled)
      // Automatic updates cover the linked machines too (#1508): one found older starts following now, not at its next connect
      if (enabled) machines?.followHub?.()
      return status
    },
  }),
  declare('updates.apply', {
    rights: { asks: applyAsks, when: "the person's Automatic updates are off, or something is running (a turn, a card waiting, background work, a terminal or a command)" },
    route: HUB,
    raw: true,
    // Answers once the install has started, not once it has finished — see the note on
    // `updates.apply` in the protocol. The rest arrives as `update_status` events.
    handler: async (_p: unknown, { updates }) => requireUpdates(updates).apply(),
  }),
  declare('updates.answerApply', {
    rights: 'window',
    route: HUB,
    // A window's answer and report for an agent's "Apply now" (#665). Without the broker (tests) nothing is waiting
    handler: async (p, { updateApply }, ctx) => {
      const a = p
      return updateApply && ctx ? updateApply.answer(ctx.client, a) : { ticket: null }
    },
  }),
  declare('updates.reportApply', {
    /** The window's report on an apply it was handed (`update_apply_go` carries the ticket to every client) */
    rights: 'window',
    route: HUB,
    handler: async (p, { updateApply }, ctx) => {
      const r = p
      if (updateApply && ctx) updateApply.report(ctx.client, r)
      return {}
    },
  }),
]
