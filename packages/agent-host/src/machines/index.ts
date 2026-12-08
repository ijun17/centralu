import { readHubAuto } from './hub-auto.js'
import { installScript, remoteRuntime } from './install.js'
import { Links } from './links-registry.js'
import { MachineFlow, osOf } from './machine-flow.js'
import type { HostMachines, MachinesDeps } from './port.js'

export type { HostMachines, Links, MachineAnswer, MachineDeps, MachineFlowHost, MachineRequest, MachinesDeps, MachinesPort, MachineTexts } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The machines, built once for the host (docs/architecture.md §2) */
export function wire(deps: MachinesDeps): HostMachines {
  return { flow: new MachineFlow(deps.host), links: (d) => new Links(d), installer: { runtime: remoteRuntime, script: installScript }, osOf, readHubAuto }
}
