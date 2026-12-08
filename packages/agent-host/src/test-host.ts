import type { MachineInfo, NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter, LinkedSessions } from './adapters/contract.js'
import type { Store } from './dev-services/store.js'
import type { SessionTexts } from './sessions/port.js'
import type { WindowRpc } from './sessions/window-rpc.js'
import { wireHost, type Host, type HostDeps } from './assembly.js'

/**
 * A host as the tests start it: the assembly's host, restored as the host's start restores it, and what main.ts wires once it
 * exists (the window's RPC, the linked machines' reader and list, the installed versions), which a test sets when it has it
 */
export type TestHost = Host & {
  useWindowRpc(rpc: WindowRpc): void
  /** The reader is made with the sessions words the host wired, as main.ts makes it */
  useLinkedReader(make: (texts: SessionTexts) => LinkedSessions): void
  useMachineList(list: () => MachineInfo[]): void
  useVersionHint(hint: (tool: ToolName) => string | null): void
}

/** The assembly's test builder (tooling/modules.js `testDoor`): every test that starts the whole host starts it here */
export function testHost(
  store: Store,
  adapters: Map<ToolName, AgentAdapter>,
  emit: (e: NormalizedEvent) => void,
  endpoint?: HostDeps['endpoint'],
  keeperOpts: HostDeps['keeperOpts'] = {},
): TestHost {
  let window: WindowRpc | null = null
  let reader: LinkedSessions | null = null
  let machines: () => MachineInfo[] = () => []
  let version: ((tool: ToolName) => string | null) | null = null
  const host = wireHost({
    store,
    adapters,
    emit,
    ...(endpoint ? { endpoint } : {}),
    keeperOpts,
    window: () => window,
    linkedReader: () => reader,
    machineList: () => machines(),
    versionHint: (tool) => version?.(tool) ?? null,
  })
  host.tenure.restore()
  return Object.assign(host, {
    useWindowRpc: (rpc: WindowRpc) => void (window = rpc),
    useLinkedReader: (make: (texts: SessionTexts) => LinkedSessions) => void (reader = make(host.parts.sessionTexts)),
    useMachineList: (list: () => MachineInfo[]) => void (machines = list),
    useVersionHint: (hint: (tool: ToolName) => string | null) => void (version = hint),
  })
}
