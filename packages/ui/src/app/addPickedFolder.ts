import type { Platform } from '@cc/platform/ports'
import { errorMessage } from '@cc/protocol/client'
import { useStore } from '../store/store.js'

export async function addPickedFolder(platform: Platform): Promise<void> {
  try {
    const picked = await platform.system.pickDirectory()
    if (picked) await useStore.getState().addProject(picked)
  } catch (e) {
    useStore.getState().setToast(errorMessage(e))
  }
}
