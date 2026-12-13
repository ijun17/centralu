import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderCatalog } from '../apps/web/src/design/catalog.js'
import { ENTRIES, NO_ENTRY_YET } from '../apps/web/src/design/entries.js'

const at = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url))
const out = at('docs/design-system/catalog.md')
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, renderCatalog(ENTRIES, readFileSync(at('docs/design-system.md'), 'utf8'), NO_ENTRY_YET))
console.log(`wrote ${out}`)
