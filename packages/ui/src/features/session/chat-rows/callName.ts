import { centraluCallLabel, centraluCallOf, type ToolSummary } from '@cc/protocol/client'
import type { AppState } from '../../../store/store.js'

type Called = Pick<ToolSummary, 'tool' | 'centralu'>
type Miniapps = readonly Pick<AppState['externalApps'][number], 'appId' | 'name'>[]

export function shownCall(item: Called, miniapps: Miniapps): NonNullable<ToolSummary['centralu']> | null {
  const read = centraluCallOf(item)
  return !read?.app || item.centralu || miniapps.some((a) => a.appId === read.app) ? read : null
}

export function callName(item: Called, miniapps: Miniapps): string {
  const call = shownCall(item, miniapps)
  if (!call) return item.tool
  return centraluCallLabel(call, miniapps.find((a) => a.appId === call.app)?.name ?? undefined)
}
