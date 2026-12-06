import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { SLOW } from './test-timing.js'
import { WINDOW_BUILDS, windowChunks } from './window-build.test-helpers.js'

/**
 * The design gallery (apps/web/design.html, apps/web/src/design/) is a dev page: a build's input is index.html alone and
 * no product module imports the gallery (dependency-cruiser `design-gallery-stays-out`), so no window build holds it
 */
const GALLERY = 'apps/web/src/design/'

describe.each(Object.entries(WINDOW_BUILDS))('the %s window build', (_, config) => {
  it('holds no module of the design gallery', async () => {
    // Not vacuous: the gallery is there to be left out
    expect(existsSync(fileURLToPath(new URL(`../${GALLERY}main.tsx`, import.meta.url)))).toBe(true)
    const modules = (await windowChunks(config, { minify: false })).flatMap((c) => c.moduleIds)
    expect(modules.length).toBeGreaterThan(0)
    expect(modules.filter((id) => id.replaceAll('\\', '/').includes(GALLERY))).toEqual([])
  }, 60_000 * SLOW)
})
