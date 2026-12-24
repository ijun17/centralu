import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'
import { aliases } from '../../tooling/aliases.js'
import { PURE_CALLS } from '../../tooling/pure-calls.mjs'
import { MAIN_URL, checkoutMarker } from '../../tooling/dev-server-checkout.js'
import { servedPolicy } from '../../tooling/served-policy.js'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

const LIVE = process.env.CC_DEV_LIVE === '1'

export default defineConfig({
  root: r('.'),
  plugins: [react(), tailwind(), checkoutMarker(LIVE)],
  resolve: {
    alias: aliases({ '@cc/platform/mock/demo': 'packages/platform/src/mock/demo.ts' }),
  },
  build: { rolldownOptions: { treeshake: { manualPureFunctions: PURE_CALLS } } },
  server: { host: '127.0.0.1', port: Number(new URL(MAIN_URL).port), strictPort: true, headers: LIVE ? { 'content-security-policy': servedPolicy() } : {} },
})
