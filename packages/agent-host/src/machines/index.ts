import { machinesHost } from './host-runtime.js'
import { MachineFlow, osOf } from './machine-flow.js'
import type { HostMachines, MachinesDeps } from './port.js'

export type { HostMachines, Links, MachinesHost, MachinesHostDeps, MachineDeps, MachineFlowHost, MachineSpec, MachinesDeps, MachinesPort, MachineTexts, ReadHubAuto } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The machines, built once for the host (docs/architecture.md §2) */
export function wire(deps: MachinesDeps): HostMachines {
  const flow = new MachineFlow(deps.host, deps.mail)
  return { flow, osOf, host: (d) => machinesHost(flow, d) }
}
