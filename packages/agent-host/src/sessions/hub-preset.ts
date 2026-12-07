import type { StartingHub } from '../links/linked-hubs.js'

/**
 * Where a session started from a linked computer is marked (#1273, `SessionInfo.startedFromHub`): an app setting per session,
 * as `agent_depth:<id>`, so an older build leaves it alone and nothing needs a migration; the session archive's purge deletes
 * it with the session (`SESSION_SETTING_OF`).
 */
export const startedFromHubKey = (sessionId: string) => `started_from_hub:${sessionId}`

/**
 * Which hub started a session here (#2067): the hub whose connection created it with `fromHub`, by its id and the name
 * it gave, as JSON. A key of its own beside `started_from_hub:` (add first, remove later): an older build reads only that
 * one, and the purge deletes both with the session. A session started by a build from before it has none
 */
export const startedByHubKey = (sessionId: string) => `started_from_hub_by:${sessionId}`

/** Records the hub that started a session here (`startedByHubKey`): at its creation, or when that hub offers after it (`LinkedHubs.awaitOffer`) */
export function recordStartingHub(settings: { setAppSetting(key: string, value: string): void }, sessionId: string, hub: StartingHub): void {
  settings.setAppSetting(startedByHubKey(sessionId), JSON.stringify({ id: hub.id, name: hub.name, ...(hub.apps !== undefined ? { apps: hub.apps } : {}) }))
}

/** The hub that started a session here (`startedByHubKey`), or null when none was recorded or the record does not read as one */
export function startingHub(settings: { appSetting(key: string): string | null }, sessionId: string): StartingHub | null {
  const raw = settings.appSetting(startedByHubKey(sessionId))
  if (!raw) return null
  try {
    const v: unknown = JSON.parse(raw)
    if (typeof v !== 'object' || v === null) return null
    const id: unknown = Reflect.get(v, 'id')
    const name: unknown = Reflect.get(v, 'name')
    const apps: unknown = Reflect.get(v, 'apps')
    return typeof id === 'string' && id && typeof name === 'string' ? { id, name, ...(typeof apps === 'boolean' ? { apps } : {}) } : null
  } catch {
    return null
  }
}

/** A session read back from the store (at startup, out of the archive) with its mark put back (#1273): its row has no column for it */
export function withHubMark<T extends { id: string; startedFromHub?: boolean }>(settings: { appSetting(key: string): string | null }, info: T): T {
  return settings.appSetting(startedFromHubKey(info.id)) === 'true' ? { ...info, startedFromHub: true } : info
}
