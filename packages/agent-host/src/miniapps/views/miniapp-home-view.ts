import type { HomeView } from './home-view.js'
import type { MiniappRef, Miniapps } from '../runtime/runtime.js'
import type { ViewHost } from './view-host.js'
import { rpcError } from '../../kernel/rpc-error.js'

export type { HomeView } from './home-view.js'

export async function openHomeView(apps: Miniapps, views: ViewHost, ref: MiniappRef, holder?: number, openKey?: string): Promise<HomeView> {
  const prior = openKey ? views.homeOpen(ref, openKey, holder) : null
  if (prior) return prior
  const home = await apps.homeView(ref)
  const concurrent = openKey ? views.homeOpen(ref, openKey, holder) : null
  if (concurrent) return concurrent
  const toolInput: Record<string, unknown> = {}
  const invoke = async () => {
    const out = await apps.call(ref, home.tool, toolInput, { kind: 'view' })
    if (!out.result) throw rpcError(out.error ?? `The home tool "${home.tool}" did not answer`)
    return { tool: home.tool, resourceUri: home.resourceUri, toolInput, toolResult: out.result, runId: out.runId }
  }
  if (openKey) {
    const { instanceId } = views.open(ref, home.resourceUri, holder)
    return views.rememberHome(instanceId, openKey, async () => ({ instanceId, ...await invoke() }))
  }
  const outcome = await invoke()
  return { ...views.open(ref, home.resourceUri, holder), ...outcome }
}
