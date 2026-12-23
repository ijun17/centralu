import type { AppReach, MiniappInfo } from '@cc/protocol/client'
import { appTitleOf } from '../../store/names.js'
import { isApp } from '../../store/appKeys.js'
import type { MiniappLinkDrop } from '../miniapp-frame/dragRelay.js'

type Unreachable = Extract<AppReach, { reachable: false }>

type DroppedApp = { title: string; root: boolean }

export function droppedApp(apps: readonly MiniappInfo[], from: MiniappLinkDrop['from']): DroppedApp {
  const app = apps.find((a) => isApp(a, from.projectId, from.appId))
  return { title: appTitleOf({ name: app?.name, appId: from.appId }), root: app?.root === true }
}

export function appReachNotice(r: Unreachable, { title: app, root }: DroppedApp, project: string): string {
  const cannot = `This session can't use ${app}'s tools`
  switch (r.reason) {
    case 'other-project':
      if (root) return `${app} is not attached to this session yet. Ask the agent to use ${app}, and it is attached.`
      return `${cannot}: the mini app belongs to ${project}. Ask in a session of ${project} to use them.`
    case 'untrusted':
      return `${cannot}: ${project} is not trusted. Trust the project to attach its mini apps.`
    case 'app-unusable':
      if (r.status === 'failed') return `${cannot}: the mini app stopped after repeated failures. Restart it from its view.`
      if (r.status === 'off') return `${cannot}: the mini app is turned off on its computer. Turn it on in Settings → Mini apps.`
      if (r.status === 'unconfirmed') return `${cannot}: the mini app is not turned on yet.`
      return `${cannot}: the mini app's manifest is not valid. Once it is fixed, the mini app attaches again.`
    case 'restart':
      return `${cannot} yet: its Codex thread started before the mini app was attached. Restart the session to attach it.`
    case 'bridge-failed':
      return `${cannot}: the mini app's bridge did not start in this session. Restart the session to try again.`
    case 'unavailable':
      return `${cannot}: the mini app is not available.`
  }
}
