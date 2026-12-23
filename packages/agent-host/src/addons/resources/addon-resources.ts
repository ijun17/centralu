import { appKeyOf, type NormalizedEvent } from '@cc/protocol'
import type { AddonIdent } from '../used-in/port.js'
import { changedBy } from './changes.js'
import type { AddonResourcesDeps, ResourceDoor } from './port.js'
import type { OnFor } from './reader.js'
import { SESSIONS_URI } from './uris.js'

export const CHANGE_WINDOW_MS = 1_000

type Listener = { addon: string; on: OnFor; updated: (uri: string) => void; pending: Set<string>; timer: NodeJS.Timeout | null }

export class AddonResources {
  private readonly listeners = new Set<Listener>()

  constructor(private readonly deps: AddonResourcesDeps) {
    this.deps.usedIn.onChanged(({ addon }) => {
      for (const l of this.listeners) if (l.addon === appKeyOf(addon)) this.queue(l, SESSIONS_URI)
    })
  }

  open(addon: AddonIdent): ResourceDoor {
    const { reader, usedIn } = this.deps
    const on: OnFor = (projectId) => usedIn.isOnFor(addon, projectId)
    return {
      projects: () => reader.projects(on),
      sessions: () => reader.sessions(on),
      transcript: (sessionId) => reader.transcript(sessionId, on),
      git: (projectId) => reader.git(projectId, on),
      listen: (updated) => {
        const l: Listener = { addon: appKeyOf(addon), on, updated, pending: new Set(), timer: null }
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
