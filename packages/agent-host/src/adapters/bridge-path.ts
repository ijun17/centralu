import { shippedPath } from '../os.js'

/**
 * The location of the bridge script, in the source tree or beside a bundle's build output (`shippedPath`).
 * Since codex starts it directly with `node <path>`, **a plain .mjs file has to exist at that spot** — the bundle script
 * copies it alongside.
 */
export function bridgePath(): string {
  return shippedPath(
    [
      new URL('./codex/centralu-bridge.mjs', import.meta.url), // the source tree
      new URL('./codex-centralu-bridge.mjs', import.meta.url), // the bundled build-output layout
    ],
    'Centralu tools bridge not found',
  )
}
