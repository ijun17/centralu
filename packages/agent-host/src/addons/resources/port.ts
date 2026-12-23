import type { UsedIn } from '../used-in/port.js'
import type { ResourceData, ResourceReader } from './reader.js'

export type { AddonResources } from './addon-resources.js'
export { ResourceReader, type OnFor, type ResourceData, type ResourceSource } from './reader.js'
export { serveResources } from './serve.js'
export { TRANSCRIPT_TEMPLATE } from './uris.js'

export type ResourceDoor = {
  projects(): { id: string; name: string }[]
  sessions(): ResourceData
  transcript(sessionId: string): ResourceData | null
  git(projectId: string): Promise<ResourceData | null>
  listen(updated: (uri: string) => void): () => void
}

export type AddonResourcesDeps = {
  reader: ResourceReader
  usedIn: Pick<UsedIn, 'isOnFor' | 'onChanged'>
  projectOf: (sessionId: string) => string | null
}
