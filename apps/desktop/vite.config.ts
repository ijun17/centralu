import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'
import { aliases } from '../../tooling/aliases.js'
import { APP_BUILD } from '../../tooling/app-build.js'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  root: r('.'),
  plugins: [react(), tailwind()],
  resolve: {
    alias: aliases({ '@cc/platform/tauri': 'packages/platform/src/tauri/index.ts' }),
  },
  build: { ...APP_BUILD, target: APP_BUILD.cssTarget, emptyOutDir: true },
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  clearScreen: false,
})
