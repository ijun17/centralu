import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig, type PlaywrightTestConfig } from '@playwright/test'
import { e2eEngine, e2eReplayPart } from './engine.js'
import { MAIN_URL, REUSE_ENV } from '../tooling/dev-server-checkout.js'

const STARTUP_PORT = 5176
const STARTUP_URL = `http://127.0.0.1:${STARTUP_PORT}`
const STARTUP_SPEC = /startup\.spec\.ts/

const RECOVERY_PORT = 5177
const RECOVERY_URL = `http://127.0.0.1:${RECOVERY_PORT}`
const RECOVERY_SPEC = /(recovery|older-host|ask-card-host|secret-host|perf-socket)\.spec\.ts/

const LINKED_PORT = 5179
const LINKED_URL = `http://127.0.0.1:${LINKED_PORT}`
const LINKED_SPEC = /(^|[\\/])linked-hosts(-webkit)?\.spec\.ts$/

const REPLAY_PORT = 5181
const REPLAY_URL = `http://127.0.0.1:${REPLAY_PORT}`
const REPLAY_SPEC = /(^|[\\/])replay\.spec\.ts$/

const ENGINE = e2eEngine()
const BROWSER = ENGINE === 'webkit' ? 'webkit' : 'chromium'
const WEBKIT_TWIN = /-webkit\.spec\.ts/
const WEBKIT_ONLY = /grid-ring\.spec\.ts/
const SERVE = (url: string) => `node ../scripts/e2e-web-server.mjs --url ${url} --`
process.env.E2E_WEB_SERVER_EVENTS ??= join(tmpdir(), `centralu-e2e-web-server-${process.pid}-${Date.now()}.jsonl`)
process.env.E2E_WEB_BUILDS ??= join(tmpdir(), `centralu-e2e-web-${process.pid}-${Date.now()}`)
const BUILT = (project: string, url: string, env: Record<string, string> = {}) => {
  const vite = 'pnpm --filter @cc/web exec vite'
  const config = '--config vite.e2e.config.ts'
  return {
    command: `${SERVE(url)} "${vite} build ${config} --emptyOutDir --logLevel warn && ${vite} preview ${config} --host 127.0.0.1 --port ${new URL(url).port} --strictPort"`,
    env: { NODE_ENV: 'development', E2E_WEB_OUT: join(process.env.E2E_WEB_BUILDS!, project), ...env },
  }
}

const replayPart = e2eReplayPart()
const leftOut = ENGINE === 'webkit' ? [WEBKIT_TWIN] : ENGINE === 'chromium' ? [WEBKIT_TWIN, WEBKIT_ONLY] : []

const projects = [
  { name: 'replay', testMatch: REPLAY_SPEC, testIgnore: leftOut, use: { baseURL: REPLAY_URL }, workers: 1 },
  { name: 'app', testIgnore: [STARTUP_SPEC, RECOVERY_SPEC, LINKED_SPEC, REPLAY_SPEC, ...leftOut] },
  { name: 'startup', testMatch: STARTUP_SPEC, use: { baseURL: STARTUP_URL } },
  { name: 'recovery', testMatch: RECOVERY_SPEC, use: { baseURL: RECOVERY_URL }, workers: 1 },
  { name: 'linked', testMatch: LINKED_SPEC, testIgnore: leftOut, use: { baseURL: LINKED_URL }, workers: 1 },
].filter((p) => (replayPart === 'only' ? p.name === 'replay' : replayPart === 'skip' ? p.name !== 'replay' : true))

type WebServer = Exclude<NonNullable<PlaywrightTestConfig['webServer']>, readonly unknown[]>
const servers: [project: string, server: WebServer][] = [
  [
    'app',
    {
      ...BUILT('app', MAIN_URL),
      url: MAIN_URL,
      reuseExistingServer: process.env[REUSE_ENV] === 'true',
      timeout: 60000,
    },
  ],
  [
    'startup',
    {
      ...BUILT('startup', STARTUP_URL, { VITE_HOST_TOKEN: '' }),
      url: STARTUP_URL,
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
  [
    'recovery',
    {
      ...BUILT('recovery', RECOVERY_URL, { VITE_HOST_TOKEN: 'e2e-recovery-token', VITE_HOST_URL: 'ws://127.0.0.1:5178' }),
      url: RECOVERY_URL,
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
  [
    'linked',
    {
      ...BUILT('linked', LINKED_URL, { VITE_HOST_TOKEN: 'e2e-linked-token', VITE_HOST_URL: 'ws://127.0.0.1:5180' }),
      url: LINKED_URL,
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
  [
    'replay',
    {
      ...BUILT('replay', REPLAY_URL, { VITE_HOST_TOKEN: 'e2e-replay-token', VITE_HOST_URL: 'ws://127.0.0.1:5182' }),
      url: REPLAY_URL,
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
]

export default defineConfig({
  metadata: { e2eBrowser: ENGINE ?? 'mixed' },
  testDir: '.',
  testMatch: /.*\.spec\.ts/,
  timeout: 20000,
  expect: { timeout: 5000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['./flaky-report.ts']],
  globalSetup: './warm-engine.ts',
  globalTeardown: './web-server-report.ts',
  use: { baseURL: MAIN_URL, trace: 'off', browserName: BROWSER },
  projects,
  webServer: servers.filter(([project]) => projects.some((p) => p.name === project)).map(([, server]) => server),
})
