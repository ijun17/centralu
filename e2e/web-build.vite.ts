import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { mergeConfig } from 'vite'
import web from '../apps/web/vite.config.js'

/**
 * The web app as the e2e suite builds and serves it (playwright.config.ts), as the dev server served it: apps/web's own
 * config, with every page of apps/web built, not only index.html, since the suite opens the harness pages beside the app;
 * and nothing minified, since scenarios read the theme's values as written (`#ffffff`, not `#fff`) and count the renders
 * of components by name.
 */
const folder = fileURLToPath(new URL('../apps/web/', import.meta.url))
const pages = readdirSync(folder).filter((f) => f.endsWith('.html'))

export default mergeConfig(web, {
  build: {
    minify: false,
    cssMinify: false,
    rolldownOptions: { input: Object.fromEntries(pages.map((f) => [f.slice(0, -'.html'.length), `${folder}${f}`])) },
  },
})
