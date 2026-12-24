import { APP_SERVER_PREFIX, appKeyOf, appServerName, type MiniappInfo } from '@cc/protocol'
import type { GivenMiniapp } from '../linked/linked-session-miniapps.js'
import type { MiniappRef } from '../rules/ref.js'

export type NamedMiniapp = { ref: MiniappRef; server: string; withheld?: string }

export type MiniappNameBook = {
  load(sessionId: string): Record<string, string>
  save(sessionId: string, names: Record<string, string>): void
}

export const MINIAPP_NAMES_PREFIX = 'session_miniapp_names:'

const nameSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/, '')

function freeServerName(appId: string, taken: ReadonlySet<string>, qualifier?: string): string {
  const base = appServerName(appId)
  if (!taken.has(base)) return base
  const stem = qualifier ? `${base}-${qualifier}` : base
  for (let n = qualifier ? 1 : 2; ; n++) {
    const name = n === 1 ? stem : `${stem}-${n}`
    if (!taken.has(name)) return name
  }
}

export const miniappNameOf = (server: string): string => (server.startsWith(APP_SERVER_PREFIX) ? server.slice(APP_SERVER_PREFIX.length) : server)

const byNameOrder = (x: Pick<MiniappInfo, 'appId' | 'projectId'>, y: Pick<MiniappInfo, 'appId' | 'projectId'>): number =>
  x.appId.localeCompare(y.appId) || (x.projectId === y.projectId ? 0 : x.projectId === null ? -1 : y.projectId === null ? 1 : x.projectId.localeCompare(y.projectId))

export function namedMiniapp<T extends { server: string }>(apps: readonly T[], name: string): T | undefined {
  const n = name.trim()
  return apps.find((a) => a.server === appServerName(n)) ?? apps.find((a) => a.server === n)
}

export class SessionMiniappNames {
  private names = new Map<string, Record<string, string>>()

  constructor(
    private readonly book: MiniappNameBook | undefined,
    private readonly projectName: ((projectId: string) => string | undefined) | undefined,
  ) {}

  reload(): void {
    this.names.clear()
  }

  give(sessionId: string, apps: readonly GivenMiniapp[], inUse: readonly string[]): NamedMiniapp[] {
    const book = this.bookOf(sessionId)
    const taken = new Set([...Object.values(book), ...inUse])
    let added = false
    const hits: NamedMiniapp[] = []
    for (const { app, nameAs: a, withheld } of [...apps].sort((x, y) => byNameOrder(x.nameAs, y.nameAs))) {
      const key = appKeyOf(a.projectId, a.appId)
      let server = book[key]
      if (!server) {
        const base = appServerName(a.appId)
        const slug = a.projectId ? nameSlug(this.projectName?.(a.projectId) ?? '') || a.projectId.slice(0, 8).toLowerCase() : 'user'
        server = !taken.has(base) ? base : freeServerName(a.appId, taken, slug)
        book[key] = server
        taken.add(server)
        added = true
      }
      hits.push({ ref: { projectId: app.projectId, appId: app.appId }, server, ...(withheld ? { withheld } : {}) })
    }
    if (added) this.book?.save(sessionId, book)
    return hits
  }

  private bookOf(sessionId: string): Record<string, string> {
    let book = this.names.get(sessionId)
    if (!book) {
      book = { ...(this.book?.load(sessionId) ?? {}) }
      this.names.set(sessionId, book)
    }
    return book
  }

  claim(sessionId: string, ref: MiniappRef, inUse: readonly string[]): string {
    const book = this.bookOf(sessionId)
    const key = appKeyOf(ref)
    const taken = new Set([...inUse, ...Object.entries(book).filter(([k]) => k !== key).map(([, server]) => server)])
    const had = book[key]
    const server = had && !taken.has(had) ? had : freeServerName(ref.appId, taken)
    if (had !== server) {
      book[key] = server
      this.book?.save(sessionId, book)
    }
    return server
  }
}
