import { defineConfig } from '@playwright/test'
import { ownServer } from '../../tooling/dev-server-checkout.js'
import { assertBrowserSandbox } from '../browser-sandbox.js'
import { uxEngine } from './engine.js'

const port = Number(process.env.UX_PORT ?? '5196')
const engine = uxEngine()
assertBrowserSandbox(engine)

export default defineConfig({
  metadata: { e2eBrowser: engine },
  testDir: '.',
  testMatch: /\.task\.ts$/,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: [['list'], ['./reporter.ts']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'off',
    browserName: engine,
    viewport: { width: 1280, height: 840 },
  },
  webServer: {
    command: `pnpm --filter @cc/web exec vite --host 127.0.0.1 --port ${port} --strictPort`,
    ...ownServer(`http://127.0.0.1:${port}`),
  },
})
