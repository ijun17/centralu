import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { mergeConfig } from 'vite'
import web from './vite.config.js'

const folder = fileURLToPath(new URL('./', import.meta.url))
const pages = readdirSync(folder).filter((f) => f.endsWith('.html'))

export default mergeConfig(web, {
  build: {
    outDir: process.env.E2E_WEB_OUT,
    minify: false,
    cssMinify: true,
    rolldownOptions: { input: Object.fromEntries(pages.map((f) => [f.slice(0, -'.html'.length), `${folder}${f}`])) },
  },
})
