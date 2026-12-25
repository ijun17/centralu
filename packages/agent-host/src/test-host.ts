import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from './adapters/contract.js'
import type { Store } from './dev-services/store.js'
import { hostLater, wireHost, type Host, type HostDeps } from './wire-host.js'
export { wireMiniapps } from './wire-host.js'

export type TestHost = Host & { readonly late: HostDeps['late'] }

export function testHost(
  store: Store,
  adapters: Map<ToolName, AgentAdapter>,
  emit: (e: NormalizedEvent) => void,
  endpoint?: HostDeps['endpoint'],
  keeperOpts: HostDeps['keeperOpts'] = {},
): TestHost {
  const late = hostLater()
  const host = wireHost({ store, adapters, emit, ...(endpoint ? { endpoint } : {}), keeperOpts, late })
  host.tenure.restore()
  host.tenure.startPrograms()
  void host.tenure.tidy()
  return { ...host, late }
}
