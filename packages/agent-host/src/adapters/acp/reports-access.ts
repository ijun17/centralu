import { realOs } from '../../os/real.js'
import { offers, type InitializeResult } from './wire.js'

export async function reportsAccess(init: InitializeResult, folder: string | undefined): Promise<{ additionalDirectories?: string[] }> {
  if (!folder || !offers(init.agentCapabilities?.sessionCapabilities?.additionalDirectories)) return {}
  return realOs().files.promises.mkdir(folder, { recursive: true }).then(
    () => ({ additionalDirectories: [folder] }),
    () => ({}),
  )
}
