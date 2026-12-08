import type { StartingHub } from './linked-hubs.js'

/**
 * A session a linked computer started (#1273, `SessionInfo.startedFromHub`) is marked by an app setting per session, so an
 * older build leaves it alone and the archive's purge deletes it with the session (`SESSION_SETTING_OF`). Which hub started it
 * (#2067: its id and name, as JSON) is a key of its own beside the mark (add first, remove later); an older session has none
 */
export const startedFromHubKey = (sessionId: string) => `started_from_hub:${sessionId}`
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
