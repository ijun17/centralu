import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { renderCatalog } from '../apps/web/src/design/catalog.js'
import { ENTRIES, NO_ENTRY_YET } from '../apps/web/src/design/entries.js'
import { SLOW } from './test-timing.js'
import { WINDOW_BUILDS, windowChunks } from './window-build.test-helpers.js'

/**
 * The design gallery (apps/web/design.html, apps/web/src/design/, the *.gallery.tsx entries beside the components): a dev
 * page whose entries every shared component has, drawn from the tokens and never a copy of them, and left out of the app
 */
const at = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url))
const GALLERY = 'apps/web/src/design/'
const COMPONENTS = 'packages/ui/src/components/'
const isGallery = (id: string) => id.replaceAll('\\', '/').includes(GALLERY) || /\.gallery\.tsx$/.test(id)

describe.each(Object.entries(WINDOW_BUILDS))('the %s window build', (_, config) => {
  it('holds no module of the design gallery', async () => {
    // Not vacuous: the gallery is there to be left out
    expect(existsSync(at(`${GALLERY}main.tsx`)) && existsSync(at(`${COMPONENTS}Button.gallery.tsx`))).toBe(true)
    const modules = (await windowChunks(config, { minify: false })).flatMap((c) => c.moduleIds)
    expect(modules.length).toBeGreaterThan(0)
    expect(modules.filter(isGallery)).toEqual([])
  }, 60_000 * SLOW)
})

/** Every PascalCase function or constant a file of components/ exports: a component, an icon */
const componentExports = (): string[] =>
  readdirSync(at(COMPONENTS))
    .filter((f) => /\.tsx?$/.test(f) && !/\.(test|gallery)\.tsx?$/.test(f))
    .flatMap((f) => [...readFileSync(at(COMPONENTS + f), 'utf8').matchAll(/^export (?:const|function) ([A-Z][a-z0-9]\w*)/gm)].map((m) => m[1] ?? ''))

describe('the gallery entries', () => {
  const covered = ENTRIES.flatMap((e) => [e.name, ...e.also])

  it('cover every component of components/, or name it in NO_ENTRY_YET', () => {
    const exported = componentExports()
    expect(exported, 'no export was read').toContain('Button')
    expect(exported.filter((name) => !covered.includes(name) && !NO_ENTRY_YET.includes(name))).toEqual([])
  })

  it('NO_ENTRY_YET only shrinks: each name is still exported, still without an entry, and the list is no longer than now', () => {
    const exported = componentExports()
    expect(NO_ENTRY_YET.filter((name) => !exported.includes(name) || covered.includes(name))).toEqual([])
    expect(NO_ENTRY_YET.length).toBeLessThanOrEqual(58)
  })

  it('write no colour as a hex value: a colour is a token', () => {
    const files = [
      ...readdirSync(at(GALLERY)).map((f) => GALLERY + f),
      ...readdirSync(at(COMPONENTS))
        .filter((f) => f.endsWith('.gallery.tsx'))
        .map((f) => COMPONENTS + f),
    ].filter((f) => /\.tsx?$/.test(f))
    expect(files.length).toBeGreaterThan(5)
    expect(files.filter((f) => /#[0-9a-fA-F]{3,8}\b/.test(readFileSync(at(f), 'utf8')))).toEqual([])
  })

  it('are what docs/design-system/catalog.md says: run `pnpm docs:design` after changing one', () => {
    const catalog = renderCatalog(ENTRIES, readFileSync(at('docs/design-system.md'), 'utf8'), NO_ENTRY_YET)
    expect(readFileSync(at('docs/design-system/catalog.md'), 'utf8')).toBe(catalog)
  })
})
