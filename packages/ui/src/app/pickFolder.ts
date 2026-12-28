import type { Platform } from '@cc/platform/ports'
import { errorMessage } from '@cc/protocol/client'
import { useStore } from '../store/store.js'

export async function pickFolder(platform: Platform, take: (path: string) => Promise<unknown> = (path) => useStore.getState().addProject(path)): Promise<void> {
  try {
    const picked = await platform.system.pickDirectory()
    if (picked) await take(picked)
  } catch (e) {
    useStore.getState().setToast(errorMessage(e))
  }
}
