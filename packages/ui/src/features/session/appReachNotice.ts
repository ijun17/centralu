import type { AppReach, ExternalAppInfo } from '@cc/protocol/client'
import { appTitleOf } from '../../store/names.js'
import { isApp } from '../../store/appKeys.js'
import type { AppLinkDrop } from '../addon-frame/dragRelay.js'

type Unreachable = Extract<AppReach, { reachable: false }>

export function droppedAppTitle(apps: readonly ExternalAppInfo[], from: AppLinkDrop['from']): string {
  const app = apps.find((a) => isApp(a, from.projectId, from.appId))
  return appTitleOf({ name: app?.name, appId: from.appId })
}

export function appReachNotice(r: Unreachable, app: string, project: string): string {
  const cannot = `This session can't use ${app}'s tools`
  switch (r.reason) {
    case 'other-project':
      return `${cannot}: the add-on belongs to ${project}. Ask in a session of ${project} to use them.`
    case 'untrusted':
      return `${cannot}: ${project} is not trusted. Trust the project to attach its add-ons.`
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
