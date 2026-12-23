import { AddonResources } from './addon-resources.js'
import type { AddonResourcesDeps } from './port.js'
import { ResourceReader } from './reader.js'
import { serveResources } from './serve.js'

export type { AddonResources, OnFor, ResourceDoor } from './port.js'
export { TRANSCRIPT_TEMPLATE } from './uris.js'
export { ResourceReader, serveResources }

export function wire(deps: AddonResourcesDeps): AddonResources {
  return new AddonResources(deps)
}
