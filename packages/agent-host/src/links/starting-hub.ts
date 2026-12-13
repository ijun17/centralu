import type { StartingHub } from './linked-hubs.js'

export const startedFromHubKey = (sessionId: string) => `started_from_hub:${sessionId}`
export const startedByHubKey = (sessionId: string) => `started_from_hub_by:${sessionId}`

export function recordStartingHub(settings: { setAppSetting(key: string, value: string): void }, sessionId: string, hub: StartingHub): void {
  settings.setAppSetting(startedByHubKey(sessionId), JSON.stringify({ id: hub.id, name: hub.name, ...(hub.apps !== undefined ? { apps: hub.apps } : {}) }))
}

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

export function withHubMark<T extends { id: string; startedFromHub?: boolean }>(settings: { appSetting(key: string): string | null }, info: T): T {
  return settings.appSetting(startedFromHubKey(info.id)) === 'true' ? { ...info, startedFromHub: true } : info
}
