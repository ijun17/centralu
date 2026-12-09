import { HubMethods, LinkedApproveResult, type LinkedAppNoticeParams, type LinkedApproveParams } from '@cc/protocol'
import { insideProjectRefusal, type ExternalApps } from './external/runtime.js'
import { sessionAddress } from '../kernel/address.js'
import type { Mailbox } from '../mail/port.js'
import { startingHub } from '../links/starting-hub.js'
import { LinkedAppCalls } from './linked-app-calls.js'
import { readCall, type ReverseCallTable } from '../links/reverse-calls.js'
import type { AppsPeers, LinkedApps, TellSession } from './linked-apps.js'
import type { LinkedHubs } from '../links/linked-hubs.js'
import { qualify, splitQualified } from '../links/machine-ids.js'
import type { LinkedApprove } from './session-apps.js'

/**
 * A project's app used from another machine (#1938, docs/plans/remote-hub.md §13), wired one way for main.ts and the
 * tests: who may reach what on each side, the linked hosts a session here uses apps of, and where an app's notice to a
 * session of another host goes. A host may be a hub and a machine at once.
 */

/** A linked machine as the hub's links hold it */
type Machine = { id: string; name: string; reachable: boolean; answersApps: boolean; call(method: string, params: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<unknown> }
type Machines = { get(id: string): Machine | undefined; all(): Machine[] }
type Runtime = Pick<ExternalApps, 'list' | 'knownTools' | 'tools' | 'call' | 'runs'>

/**
 * What a hub answers a machine (`hub.apps`, `hub.appCall`): the apps of the project a hub session's started agent works
 * for (§13.5), found from the hub's own record of it, never from what the call says. Any other session of the machine is
 * refused until the owner's card for it lands (§13.13 question 1, PR 3)
 */
export function hubAppCalls(rt: Runtime, o: { selfName: () => string; parentProject: (qualifiedSessionId: string) => string | null; projectName: (id: string) => string }): LinkedAppCalls {
  return new LinkedAppCalls({
    rt,
    reach: (from, session, app) => app.projectId !== null && o.parentProject(qualify(from.id, session)) === app.projectId,
    refusal: (from, session) =>
      o.parentProject(qualify(from.id, session)) === null ? `Only the agents ${o.selfName()}'s sessions started on ${from.name} use ${o.selfName()}'s apps; other sessions there cannot yet. Nothing ran.` : null,
    appRefusal: () => null,
    projectName: o.projectName,
  })
}

/**
 * What a machine answers its hub (`host.apps`, `host.appCall`): what a session of another project here may attach (the
 * "May attach" table of domain-model.md): a trusted project's root app, with no card. A project's inner app is that
 * project's, and a call to it is told so as a session here is (`insideProjectRefusal`), named `<project>/<app>`
 */
export function machineAppCalls(rt: Runtime, o: { projectName: (id: string) => string }): LinkedAppCalls {
  return new LinkedAppCalls({
    rt,
    reach: (_from, _session, app) => app.root === true,
    refusal: () => null,
    appRefusal: (app) => (app.projectId !== null && app.root !== true ? insideProjectRefusal(`${o.projectName(app.projectId)}/${app.appId}`) : null),
    projectName: o.projectName,
  })
}

/**
 * The linked hosts a session here uses apps of (`LinkedApps`): on a hub every machine it links; on a machine the hub that
 * started the session (`startingHub`), and only that one, so a started agent never reaches another hub's apps. Whether
 * that hub gives it apps is `LinkedApps.givingHub`'s to say
 */
export function appsPeers(o: { machines?: Machines; hubs?: Pick<LinkedHubs, 'appsPeer'>; settings?: { appSetting(key: string): string | null } }): AppsPeers {
  return {
    machines: () =>
      (o.machines?.all() ?? []).map((m) => ({
        id: m.id,
        name: m.name,
        reachable: m.reachable,
        answers: m.answersApps,
        gives: false,
        call: (method, params, timeoutMs, signal) => m.call(`host.${method}`, params, timeoutMs, signal),
      })),
    startedBy: (sessionId) => {
      const hub = o.settings ? startingHub(o.settings, sessionId) : null
      return hub ? { hub, link: o.hubs?.appsPeer(hub.id) } : null
    },
  }
}

/**
 * Where an app's notice to a session of a linked host goes (`uses.notices`, §13.3): the session's id here is qualified by
 * its host, as the run recorded it, and the notice is passed on as `host.appNotice` to a machine or `hub.appNotice` to a
 * hub. null for a session of this host's own, which the caller delivers itself
 */
export function linkedNotices(o: { machines?: Machines; hubs?: Pick<LinkedHubs, 'appsPeer'> }): (sessionId: string, text: string, app: { appId: string; projectId: string | null; name: string }) => Promise<void> | null {
  return (sessionId, text, app) => {
    const split = splitQualified(sessionId)
    if (!split || app.projectId === null) return null
    const params: LinkedAppNoticeParams = { session: split.id, projectId: app.projectId, appId: app.appId, name: app.name, text }
    const machine = o.machines?.get(split.machine)
    if (machine) return machine.call('host.appNotice', params).then(() => undefined)
    const hub = o.hubs?.appsPeer(split.machine)
    if (hub) return hub.call('appNotice', params, 30_000).then(() => undefined)
    return null
  }
}

/**
 * Where a hop of an app chain made for a linked host's session is decided (#2633, owner 12-06): that session's own host, asked as
 * `host.approveAppCall` (a machine) or `hub.approveAppCall` (a hub), its answer read as the protocol says. The ask outlives the card by
 * a margin, and `signal` withdraws it there (`call.cancel`). null for a host not linked here
 */
export function linkedApprovals(o: { machines?: Machines; hubs?: Pick<LinkedHubs, 'appsPeer'> }): LinkedApprove {
  return (peer, p, signal) => {
    const within = p.waitMs + APPROVE_MARGIN_MS
    const machine = o.machines?.get(peer)
    const hub = machine ? undefined : o.hubs?.appsPeer(peer)
    const asked = machine ? machine.call('host.approveAppCall', p, within, signal) : hub?.call('approveAppCall', p, within, signal)
    return asked ? asked.then((r) => LinkedApproveResult.parse(r)) : null
  }
}

/** How much longer than its card an ask across waits, so the card's own end is what answers */
const APPROVE_MARGIN_MS = 15_000

/**
 * When a linked host that refused a session's app call may be back (`LinkedApps.back`): a hub that offers again, as one
 * that offers apps offers mail too, and a machine that answers this hub's offer. The result is the links'
 * `onOfferAnswered`, run after `answered`, the rest of what that answer does
 */
export function appsBackOn(
  linked: Pick<LinkedApps, 'back'>,
  o: { hubs?: Pick<LinkedHubs, 'onMailOffer'>; answered?: (machineId: string) => void },
): (machineId: string) => void {
  o.hubs?.onMailOffer((hubId) => linked.back(hubId))
  return (machineId) => {
    o.answered?.(machineId)
    linked.back(machineId)
  }
}

/** How a session here hears that a linked host which refused its app call is back (`LinkedApps.back`): Centralu's notice in its mail */
export function appsBackNotice(service: Pick<Mailbox, 'notice'>, hostId: string): TellSession {
  return (sessionId, body, dedupeKey) => void service.notice(sessionAddress(hostId, sessionId), { body, facts: {}, dedupeKey })
}

/**
 * This computer's apps used from a linked machine (#1938, docs/plans/remote-hub.md §13.5), for the link's table
 * (`ReverseCallTable`): answered with no switch, as `LinkedAppCalls` decides who may reach what; a machine's app's notice to a
 * session here that called it; and the machine's ask about a chain hop for a session here, taken only while that session has
 * an app call into the machine (`approveForLinked`)
 */
export function appsReverse(reverse: Pick<ReverseCallTable, 'onReverse'>, apps: {
  calls: Pick<LinkedAppCalls, 'list' | 'call' | 'cancel'>
  notice(machine: { id: string; name: string }, p: LinkedAppNoticeParams): Promise<void>
  /** A machine's ask about a hop of a chain made for a session here, decided as its own (`hub.approveAppCall`) */
  approve(machine: { id: string; name: string }, p: LinkedApproveParams, signal: AbortSignal): Promise<{ refused: string | null }>
}): void {
  reverse.onReverse('its apps', {
    'hub.apps': async (machine, params) => {
      const p = readCall(HubMethods['hub.apps'].params.safeParse(params))
      return { apps: await apps.calls.list(machine, p.session, p.start) }
    },
    'hub.appCall': (machine, params) => apps.calls.call(machine, readCall(HubMethods['hub.appCall'].params.safeParse(params))),
    'hub.appCancel': async (machine, params) => {
      apps.calls.cancel(machine, readCall(HubMethods['hub.appCancel'].params.safeParse(params)).call)
      return { ok: true }
    },
    'hub.appNotice': async (machine, params) => {
      await apps.notice(machine, readCall(HubMethods['hub.appNotice'].params.safeParse(params)))
      return { ok: true }
    },
    'hub.approveAppCall': (machine, params, signal) => apps.approve(machine, readCall(HubMethods['hub.approveAppCall'].params.safeParse(params)), signal),
  })
}
