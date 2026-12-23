import { noSuchAppText, sameApp, type ExternalAppInfo } from '@cc/protocol'
import { NO_EXTERNAL_APPS, requireService, rpcError } from '../../kernel/rpc-error.js'
import { asObj } from '../../kernel/json-value.js'
import { project } from '../../links/routes.js'
import { ack, declare, type Declaration } from '../../rpc/declare.js'
import { notSwitchedOn } from '../../transport/method-rights.js'
import type { AddonIdent, UsedIn } from './port.js'

type AddonsContext = { externalApps?: { list(): readonly ExternalAppInfo[] }; usedIn?: UsedIn }

function listOf(ref: { projectId: string | null; appId: string }, { externalApps, usedIn }: AddonsContext): { addon: AddonIdent; list: UsedIn } {
  const addon = requireService(externalApps, NO_EXTERNAL_APPS).list().find((a) => sameApp(a, ref))
  if (!addon) throw rpcError(noSuchAppText(ref))
  return { addon, list: requireService(usedIn, NO_EXTERNAL_APPS) }
}

const turnsOn = (params: unknown): boolean => {
  const { projects } = asObj(params)
  return !Array.isArray(projects) || projects.length > 0
}

export const DECLARATIONS: readonly Declaration<AddonsContext>[] = [
  declare('addons.setUsedIn', {
    rights: { asks: turnsOn, when: 'the list names a project' },
    route: project(undefined, (p, q) => ({ ...p, projects: Array.isArray(p.projects) ? p.projects.map((id: unknown) => q.strip(id, 'The project')) : p.projects })),
    handler: async ({ addonId, projectId, projects }, ctx) => {
      const { addon, list } = listOf({ appId: addonId, projectId }, ctx)
      return ack(list.write(addon, projects))
    },
  }),
  declare('apps.setOff', {
    rights: { asks: notSwitchedOn('off'), when: 'it turns the app back on' },
    route: project(),
    handler: async ({ appId, projectId, off }, ctx) => {
      const { addon, list } = listOf({ appId, projectId }, ctx)
      return ack(list.setOff(addon, off))
    },
  }),
]
