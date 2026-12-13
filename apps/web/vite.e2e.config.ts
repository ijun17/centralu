import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import tailwind from '@tailwindcss/vite'
import { mergeConfig, type PluginOption } from 'vite'
import web from './vite.config.js'

const folder = fileURLToPath(new URL('./', import.meta.url))
const pages = readdirSync(folder).filter((f) => f.endsWith('.html'))
const isTailwind = (p: PluginOption) => typeof p === 'object' && p !== null && 'name' in p && p.name.startsWith('@tailwindcss/vite')

export default mergeConfig(
  { ...web, plugins: (web.plugins ?? []).flat(3).filter((p) => !isTailwind(p)) },
  {
    plugins: [tailwind({ optimize: false })],
    build: {
      outDir: process.env.E2E_WEB_OUT,
      minify: false,
      cssMinify: false,
      rolldownOptions: { input: Object.fromEntries(pages.map((f) => [f.slice(0, -'.html'.length), `${folder}${f}`])) },
    },
  },
)
