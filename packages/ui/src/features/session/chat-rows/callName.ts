import { centraluCallLabel, centraluCallOf, type ToolSummary } from '@cc/protocol/client'
import type { AppState } from '../../../store/store.js'

type Called = Pick<ToolSummary, 'tool' | 'centralu'>
type Addons = readonly Pick<AppState['externalApps'][number], 'appId' | 'name'>[]

export function shownCall(item: Called, addons: Addons): NonNullable<ToolSummary['centralu']> | null {
  const read = centraluCallOf(item)
  return !read?.app || item.centralu || addons.some((a) => a.appId === read.app) ? read : null
}

export function callName(item: Called, addons: Addons): string {
  const call = shownCall(item, addons)
  if (!call) return item.tool
  return centraluCallLabel(call, addons.find((a) => a.appId === call.app)?.name ?? undefined)
}
