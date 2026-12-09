import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { mergeConfig } from 'vite'
import web from '../apps/web/vite.config.js'

/**
 * The web app as the e2e suite builds and serves it (playwright.config.ts): apps/web's own config, with every page of
 * apps/web built, not only index.html, since the suite opens the harness pages beside the app.
 */
const folder = fileURLToPath(new URL('../apps/web/', import.meta.url))
const pages = readdirSync(folder).filter((f) => f.endsWith('.html'))

export default mergeConfig(web, {
  build: { rolldownOptions: { input: Object.fromEntries(pages.map((f) => [f.slice(0, -'.html'.length), `${folder}${f}`])) } },
})
