import { appKeyOf, type NormalizedEvent } from '@cc/protocol'
import type { MiniappIdent } from '../used-in/port.js'
import { changedBy, rowsChangedSomewhere } from './changes.js'
import type { MiniappResourcesDeps, ResourceDoor } from './port.js'
import type { OnFor } from './reader.js'
import { SESSIONS_URI } from './uris.js'

export const CHANGE_WINDOW_MS = 1_000

const OWN_LIST = ''

type Listener = {
  miniapp: string
  on: OnFor
  updated: (uri: string) => void
  pending: Map<string, Set<string>>
  timer: NodeJS.Timeout | null
  shared: string
}

export class MiniappResources {
  private readonly listeners = new Set<Listener>()

  constructor(private readonly deps: MiniappResourcesDeps) {
    this.deps.usedIn.onChanged(({ miniapp }) => {
      for (const l of this.listeners) {
        if (l.miniapp !== appKeyOf(miniapp)) continue
        l.shared = this.deps.reader.sharedFacts(l.on)
        this.queue(l, SESSIONS_URI, OWN_LIST)
      }
    })
  }

  open(miniapp: MiniappIdent): ResourceDoor {
    const { reader, usedIn } = this.deps
    const on: OnFor = (projectId) => usedIn.isOnFor(miniapp, projectId)
    return {
      projects: () => reader.projects(on),
      sessions: () => reader.sessions(on),
      transcript: (sessionId) => reader.transcript(sessionId, on),
      git: (projectId) => reader.git(projectId, on),
      listen: (updated) => {
        const l: Listener = { miniapp: appKeyOf(miniapp), on, updated, pending: new Map(), timer: null, shared: reader.sharedFacts(on) }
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
    if (rowsChangedSomewhere(e)) return this.compareShared()
    for (const c of changedBy(e, (sessionId) => this.deps.reader.projectOf(sessionId))) {
      for (const l of this.listeners) this.queue(l, c.uri, c.projectId)
    }
  }

  private compareShared(): void {
    const asking = this.deps.reader.asksPerson()
    for (const l of this.listeners) {
      const now = this.deps.reader.sharedFacts(l.on, asking)
      if (now === l.shared) continue
      l.shared = now
      this.queue(l, SESSIONS_URI, OWN_LIST)
    }
  }

  private queue(l: Listener, uri: string, projectId: string): void {
    const from = l.pending.get(uri)
    if (from) from.add(projectId)
    else l.pending.set(uri, new Set([projectId]))
    l.timer ??= setTimeout(() => {
      l.timer = null
      const pending = [...l.pending]
      l.pending.clear()
      for (const [u, projects] of pending) if ([...projects].some((p) => p === OWN_LIST || l.on(p))) l.updated(u)
    }, CHANGE_WINDOW_MS).unref()
  }
}
