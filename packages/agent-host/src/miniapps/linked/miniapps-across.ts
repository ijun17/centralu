import { HubMethods, type LinkedAppNoticeParams } from '@cc/protocol'
import { insideProjectRefusal, type Miniapps } from '../runtime/runtime.js'
import { mayCall } from '../rules/reach.js'
import { sessionAddress } from '../../kernel/address.js'
import type { DownReason } from '../../kernel/across-fact.js'
import type { Mailbox } from '../../mail/port.js'
import { startingHub } from '../../links/starting-hub.js'
import { LinkedMiniappCalls } from './linked-miniapp-calls.js'
import { readCall, type ReverseCallTable } from '../../links/reverse-calls.js'
import type { MiniappsPeers, LinkedMiniapps, TellSession } from './linked-miniapps.js'
import type { LinkedHubs } from '../../links/linked-hubs.js'
import { qualify, splitQualified } from '../../links/machine-ids.js'

type Machine = { id: string; name: string; reachable: boolean; readonly down?: DownReason; answersApps: boolean; call(method: string, params: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<unknown> }
type Machines = { get(id: string): Machine | undefined; all(): Machine[] }
type Runtime = Pick<Miniapps, 'list' | 'knownTools' | 'tools' | 'call' | 'runs'>

export function hubMiniappCalls(rt: Runtime, o: { selfName: () => string; parentProject: (qualifiedSessionId: string) => string | null; projectName: (id: string) => string }): LinkedMiniappCalls {
  return new LinkedMiniappCalls({
    rt,
    reach: (from, session, app) => app.projectId !== null && o.parentProject(qualify(from.id, session)) === app.projectId,
    refusal: (from, session) =>
      o.parentProject(qualify(from.id, session)) === null ? `Only the agents ${o.selfName()}'s sessions started on ${from.name} use ${o.selfName()}'s mini apps; other sessions there cannot yet. Nothing ran.` : null,
    appRefusal: () => null,
    projectName: o.projectName,
  })
}

export function machineMiniappCalls(rt: Runtime, o: { projectName: (id: string) => string }): LinkedMiniappCalls {
  return new LinkedMiniappCalls({
    rt,
    reach: (_from, _session, app) => mayCall(app, null),
    refusal: () => null,
    appRefusal: (app) => (app.projectId !== null && !mayCall(app, null) ? insideProjectRefusal(`${o.projectName(app.projectId)}/${app.appId}`) : null),
    projectName: o.projectName,
  })
}

export function miniappsPeers(o: { machines?: Machines; hubs?: Pick<LinkedHubs, 'appsPeer'>; settings?: { appSetting(key: string): string | null } }): MiniappsPeers {
  return {
    machines: () =>
      (o.machines?.all() ?? []).map((m) => ({
        id: m.id,
        name: m.name,
        reachable: m.reachable,
        down: m.down,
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

export function miniappsBackOn(
  linked: Pick<LinkedMiniapps, 'back'>,
  o: { hubs?: Pick<LinkedHubs, 'onMailOffer'>; answered?: (machineId: string) => void },
): (machineId: string) => void {
  o.hubs?.onMailOffer((hubId) => linked.back(hubId))
  return (machineId) => {
    o.answered?.(machineId)
    linked.back(machineId)
  }
}

export function miniappsBackNotice(service: Pick<Mailbox, 'notice'>, hostId: string): TellSession {
  return (sessionId, body, dedupeKey) => void service.notice(sessionAddress(hostId, sessionId), { body, facts: {}, dedupeKey })
}

export function miniappsReverse(reverse: Pick<ReverseCallTable, 'onReverse'>, apps: {
  calls: Pick<LinkedMiniappCalls, 'list' | 'call' | 'cancel'>
  notice(machine: { id: string; name: string }, p: LinkedAppNoticeParams): Promise<void>
}): void {
  reverse.onReverse('its mini apps', {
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
    'hub.approveAppCall': () => Promise.resolve({ refused: null }),
  })
}
