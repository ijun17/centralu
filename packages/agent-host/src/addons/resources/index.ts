import { AddonResources } from './addon-resources.js'
import type { AddonResourcesDeps } from './port.js'

export type { AddonResources, OnFor, ResourceDoor } from './port.js'

export function wire(deps: AddonResourcesDeps): AddonResources {
  return new AddonResources(deps)
}
