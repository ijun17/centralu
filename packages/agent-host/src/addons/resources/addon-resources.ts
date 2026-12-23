import type { NormalizedEvent } from '@cc/protocol'
import { changedBy } from './changes.js'
import type { OnFor, ResourceData, ResourceReader } from './reader.js'

export const CHANGE_WINDOW_MS = 1_000

export type AddonKey = { appId: string; projectId: string | null; root?: boolean }

export type ResourceDoor = {
  projects(): { id: string; name: string }[]
  sessions(): ResourceData
  transcript(sessionId: string): ResourceData | null
  git(projectId: string): Promise<ResourceData | null>
  listen(updated: (uri: string) => void): () => void
}

type Listener = { on: OnFor; updated: (uri: string) => void; pending: Set<string>; timer: NodeJS.Timeout | null }

export type AddonResourcesDeps = {
  reader: ResourceReader
  isOnFor(addon: AddonKey, projectId: string): boolean
  projectOf(sessionId: string): string | null
}

export class AddonResources {
  private readonly listeners = new Set<Listener>()

  constructor(private readonly deps: AddonResourcesDeps) {}

  open(addon: AddonKey): ResourceDoor {
    const { reader, isOnFor } = this.deps
    const on: OnFor = (projectId) => projectId !== null && isOnFor(addon, projectId)
    return {
      projects: () => reader.projects(on),
      sessions: () => reader.sessions(on),
      transcript: (sessionId) => reader.transcript(sessionId, on),
      git: (projectId) => reader.git(projectId, on),
      listen: (updated) => {
        const l: Listener = { on, updated, pending: new Set(), timer: null }
        this.listeners.add(l)
        return () => {
          this.listeners.delete(l)
          if (l.timer) clearTimeout(l.timer)
        }
      },
    }
  }

  heard(e: NormalizedEvent): void {
    if (this.listeners.size === 0) return
    for (const c of changedBy(e, this.deps.projectOf)) {
      for (const l of this.listeners) if (c.everyone || l.on(c.projectId)) this.queue(l, c.uri)
    }
  }

  private queue(l: Listener, uri: string): void {
    l.pending.add(uri)
    l.timer ??= setTimeout(() => {
      l.timer = null
      const uris = [...l.pending]
      l.pending.clear()
      for (const u of uris) l.updated(u)
    }, CHANGE_WINDOW_MS).unref()
  }
}
