import { MiniappResources } from './miniapp-resources.js'
import type { MiniappResourcesDeps } from './port.js'

export type { MiniappResources, OnFor, ResourceDoor } from './port.js'

export function wire(deps: MiniappResourcesDeps): MiniappResources {
  return new MiniappResources(deps)
}
