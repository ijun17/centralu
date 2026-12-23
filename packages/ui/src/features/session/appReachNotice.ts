import type { AppReach, ExternalAppInfo } from '@cc/protocol/client'
import { appTitleOf, machineNameOf } from '../../store/names.js'
import { isApp } from '../../store/appKeys.js'
import type { AppLinkDrop } from '../addon-frame/dragRelay.js'

type Unreachable = Extract<AppReach, { reachable: false }>

export function droppedAppTitle(apps: readonly ExternalAppInfo[], from: AppLinkDrop['from']): string {
  const app = apps.find((a) => isApp(a, from.projectId, from.appId, from.machine))
  return appTitleOf({ name: app?.name, appId: from.appId })
}

export function otherMachineNotice(
  from: AppLinkDrop['from'],
  sessionMachine: string | null | undefined,
  apps: readonly ExternalAppInfo[],
  machines: Readonly<Record<string, { name: string }>>,
): string | null {
  const appMachine = from.machine ?? null
  if (from.projectId !== null || appMachine === (sessionMachine ?? null)) return null
  return `${droppedAppTitle(apps, from)} runs on ${appMachine === null ? 'this computer' : machineNameOf(machines, appMachine)}, and this session is on another computer.`
}

export type AppDropVerdict = { kind: 'tell'; text: string; reason: 'other-machine' } | { kind: 'ask' }

export function appDropVerdict(
  from: AppLinkDrop['from'],
  sessionMachine: string | null | undefined,
  apps: readonly ExternalAppInfo[],
  machines: Readonly<Record<string, { name: string }>>,
): AppDropVerdict {
  const text = otherMachineNotice(from, sessionMachine, apps, machines)
  return text === null ? { kind: 'ask' } : { kind: 'tell', text, reason: 'other-machine' }
}

export function appReachNotice(r: Unreachable, app: string, project: string | null): string {
  const cannot = `This session can't use ${app}'s tools`
  switch (r.reason) {
    case 'other-project':
      return project === null
        ? `${cannot}: it is one of your add-ons, which only the Assistant can use.`
        : `${cannot}: the add-on belongs to ${project}. Ask in a session of ${project} to use them.`
    case 'untrusted':
      return `${cannot}: ${project ?? 'its project'} is not trusted. Trust the project to attach its add-ons.`
    case 'app-unusable':
      if (r.status === 'failed') return `${cannot}: the add-on stopped after repeated failures. Restart it from its view.`
      if (r.status === 'off') return `${cannot}: the add-on is turned off on its computer. Turn it on in Settings → Add-ons.`
      if (r.status === 'unconfirmed') return `${cannot}: the add-on is not turned on yet.`
      return `${cannot}: the add-on's manifest is not valid. Once it is fixed, the add-on attaches again.`
    case 'restart':
      return `${cannot} yet: its Codex thread started before the add-on was attached. Restart the session to attach it.`
    case 'bridge-failed':
      return `${cannot}: the add-on's bridge did not start in this session. Restart the session to try again.`
    case 'unavailable':
      return `${cannot}: the add-on is not available.`
  }
}
