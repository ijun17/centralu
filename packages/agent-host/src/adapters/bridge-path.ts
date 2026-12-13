import { shippedPath } from '../os.js'

export function bridgePath(): string {
  return shippedPath(
    [
      new URL('./codex/centralu-bridge.mjs', import.meta.url),
      new URL('./codex-centralu-bridge.mjs', import.meta.url),
    ],
    'Centralu tools bridge not found',
  )
}
