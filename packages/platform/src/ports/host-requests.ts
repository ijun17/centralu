import type { DevTab, HostRequest } from '@cc/protocol/client'

export interface HostRequestsPort {
  list(): Promise<HostRequest[]>
  answer(requestId: string, decision: 'allow' | 'deny'): Promise<{ ok: boolean }>
  devTabs(): Promise<DevTab[]>
  revokeDevTab(id: string): Promise<void>
}
