import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import tailwind from '@tailwindcss/vite'
import { mergeConfig, type PluginOption } from 'vite'
import web from './vite.config.js'

/**
 * The web app as the e2e suite builds and serves it (e2e/playwright.config.ts), as the dev server served it: this folder's
 * own config, with every page here built, not only index.html, since the suite opens the harness pages beside the app;
 * and nothing minified or optimized, Tailwind's CSS included, since scenarios read the theme's values as written
 * (`#ffffff`, not `#fff`) and count the renders of components by name.
 */
const folder = fileURLToPath(new URL('./', import.meta.url))
const pages = readdirSync(folder).filter((f) => f.endsWith('.html'))
const isTailwind = (p: PluginOption) => typeof p === 'object' && p !== null && 'name' in p && p.name.startsWith('@tailwindcss/vite')

export default mergeConfig(
  { ...web, plugins: (web.plugins ?? []).flat(3).filter((p) => !isTailwind(p)) },
  {
    plugins: [tailwind({ optimize: false })],
    build: {
      // The project's own folder (E2E_WEB_OUT, from the suite's config), which `vite preview` serves too
      outDir: process.env.E2E_WEB_OUT,
      minify: false,
      cssMinify: false,
      rolldownOptions: { input: Object.fromEntries(pages.map((f) => [f.slice(0, -'.html'.length), `${folder}${f}`])) },
    },
  },
)
