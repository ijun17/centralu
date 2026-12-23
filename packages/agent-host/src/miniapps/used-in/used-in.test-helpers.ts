import { UsedIn } from './used-in.js'
import type { UsedInStore } from './port.js'

export { UsedIn }

export function memoryUsedIn(): UsedIn {
  const rows = new Map<string, string>()
  const settings: UsedInStore = {
    appSetting: (k) => rows.get(k) ?? null,
    setAppSetting: (k, v) => void rows.set(k, v),
    deleteAppSetting: (k) => void rows.delete(k),
    settingKeys: (prefix) => [...rows.keys()].filter((k) => k.startsWith(prefix)),
  }
  return new UsedIn(settings)
}
