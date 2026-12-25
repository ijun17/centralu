import { defineConfig } from '@playwright/test'
import { ownServer } from '../tooling/dev-server-checkout.js'
import { assertBrowserSandbox } from './browser-sandbox.js'

const port = Number(process.env.STYLE_SNAPSHOT_PORT ?? '5198')
assertBrowserSandbox(process.env.STYLE_SNAPSHOT_BROWSER === 'webkit' ? 'webkit' : 'chromium')

export default defineConfig({
  testDir: '.',
  testMatch: /style-snapshot\.spec\.ts/,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'off' },
  webServer: {
    command: `pnpm --filter @cc/web exec vite --host 127.0.0.1 --port ${port} --strictPort`,
    ...ownServer(`http://127.0.0.1:${port}`),
  },
})
