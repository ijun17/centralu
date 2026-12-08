import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from './adapters/contract.js'
import type { Store } from './dev-services/store.js'
import { hostLater, wireHost, type Host, type HostDeps } from './assembly.js'

/**
 * A host as the tests start it: the assembly's host, restored as the host's start restores it, with the values made after it
 * (`hostLater`: the window's RPC, the linked machines' reader and list, the installed versions), which a test sets when it has them
 */
export type TestHost = Host & { readonly late: HostDeps['late'] }

/** The assembly's test builder (tooling/modules.js `testDoor`): every test that starts the whole host starts it here */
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
  return { ...host, late }
}
