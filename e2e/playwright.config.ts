import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig, type PlaywrightTestConfig } from '@playwright/test'
import { e2eEngine, e2eReplayPart } from './engine.js'
import { MAIN_URL, REUSE_ENV } from '../tooling/dev-server-checkout.js'

/**
 * Only the startup-screen test runs on its **own** server.
 *
 * What startup.spec.ts checks is "what happens when the app comes up with no token", and that
 * token is baked in when the app is built or the dev server starts. A person who followed CONTRIBUTING and started
 * `VITE_HOST_TOKEN=... pnpm dev` has a server on 5174 that **does** have a token, and if
 * reuseExistingServer attaches to that one, the test fails without knowing what it was even
 * measuring. So this one suite alone starts fresh on a different port, with no reuse, and the
 * token is explicitly emptied out.
 */
const STARTUP_PORT = 5176
const STARTUP_URL = `http://127.0.0.1:${STARTUP_PORT}`
const STARTUP_SPEC = /startup\.spec\.ts/

/**
 * The recovery suite (#82) runs the real web platform against a real host process, so its UI has
 * to be built with a token and a host address — the address of the TCP relay the spec puts in
 * front of the host (e2e/fixtures/real-host.ts), which lets the spec drop the page's socket and
 * restart the host behind it. Its own server for the same reason as the startup suite's: the
 * token and address are baked in when its app is built.
 */
const RECOVERY_PORT = 5177
const RECOVERY_URL = `http://127.0.0.1:${RECOVERY_PORT}`
// The older-host suite (#280), the question card against a real host (#2327) and streaming over the socket (#2792) run the
// same way: the real web platform, a real host, the relay on 5178
const RECOVERY_SPEC = /(recovery|older-host|ask-card-host|perf-socket)\.spec\.ts/

/**
 * The linked-hosts suite (#82) runs the real web platform against two real hosts linked to each
 * other (e2e/fixtures/linked-hosts.ts), the page reaching the hub through a relay on 5180. Its own
 * server and one worker, for the same reasons as the recovery suite's.
 */
const LINKED_PORT = 5179
const LINKED_URL = `http://127.0.0.1:${LINKED_PORT}`
const LINKED_SPEC = /(^|[\\/])linked-hosts(-webkit)?\.spec\.ts$/

/**
 * The replay suite (#1498) plays recorded sessions on a host of the same kind as the linked suite's (the real web platform
 * against a real host, the page reaching it through a relay on 5182, e2e/fixtures/replay-host.ts), with its own server
 * and one worker for the same reasons. Its own project, not a spec of the linked project: a shard is a run of tests in the
 * order of the projects (`--shard` cuts that list into equal runs), so the replay's 60 tests of 5 to 10 seconds each fell all
 * in one shard (first the last, with the linked project's, #2049; then the first, listed first), and their single worker made
 * them a floor of about 8 minutes under that shard's time on a slow runner. CI plays the replay on its own, cut by `--shard`
 * across all the shards, and then the other projects (`E2E_REPLAY`, engine.ts), so each shard holds its share of both.
 */
const REPLAY_PORT = 5181
const REPLAY_URL = `http://127.0.0.1:${REPLAY_PORT}`
const REPLAY_SPEC = /(^|[\\/])replay\.spec\.ts$/

/**
 * The engine the suite runs in. Unset (`pnpm e2e`), Chromium, with the scenarios that most depend
 * on the engine run a second time in WebKit by their `-webkit.spec.ts` twins, except on Windows, where the
 * app is Chromium and Playwright's WebKit cannot drag (engine.ts). `E2E_BROWSER` names
 * one engine and runs every spec in it, which is what CI does, once per engine (the `e2e (webkit)`
 * and `e2e (chromium)` jobs in .github/workflows/build.yml): WebKit is the desktop app on macOS and
 * Linux (WKWebView, WebKitGTK), Chromium is the app on Windows (WebView2).
 *
 * A one-engine run leaves out what the other engine's run covers. A twin only repeats its base
 * spec in WebKit, so both runs leave it out (tooling/e2e-webkit-twins.test.ts holds every twin to
 * that). grid-ring.spec.ts is a WebKit scenario with no Chromium half, so the Chromium run leaves it
 * out too. Any other spec that picks WebKit itself fails the Chromium run, which installs no WebKit.
 */
const ENGINE = e2eEngine()
const BROWSER = ENGINE === 'webkit' ? 'webkit' : 'chromium'
const WEBKIT_TWIN = /-webkit\.spec\.ts/
const WEBKIT_ONLY = /grid-ring\.spec\.ts/
/**
 * Every web server runs under scripts/e2e-web-server.mjs (#651): Playwright starts a `webServer` once, so a vite
 * that died mid-run (a V8 abort under Node 26.9) failed every later test with ERR_CONNECTION_RESET. The script
 * says that it died and how, and starts it again. A `webServer` command runs in this file's folder.
 */
const SERVE = (url: string) => `node ../scripts/e2e-web-server.mjs --url ${url} --`
// Where the servers record a death, read after the run by web-server-report.ts. Set once, by the runner: the workers
// load this file too, and inherit the runner's value
process.env.E2E_WEB_SERVER_EVENTS ??= join(tmpdir(), `centralu-e2e-web-server-${process.pid}-${Date.now()}.jsonl`)
// Where this run's builds go, one folder per project, removed after the run by web-server-report.ts; set once as above
process.env.E2E_WEB_BUILDS ??= join(tmpdir(), `centralu-e2e-web-${process.pid}-${Date.now()}`)
/**
 * A server serves the web app built for its project (#2697): the dev server transformed the app's modules again on every
 * page load, about half of the suite's time. The build is a development one (`NODE_ENV`, as the dev server's is), so
 * `import.meta.env.DEV` and React's own checks stay as they were. Each project bakes its token and host address in (its
 * `env`), so each builds its own. The command is one argument to the keeper, which starts it again whole when it dies.
 */
const BUILT = (project: string, url: string, env: Record<string, string> = {}) => {
  const vite = 'pnpm --filter @cc/web exec vite'
  const config = '--config vite.e2e.config.ts'
  return {
    command: `${SERVE(url)} "${vite} build ${config} --emptyOutDir --logLevel warn && ${vite} preview ${config} --host 127.0.0.1 --port ${new URL(url).port} --strictPort"`,
    // The build's folder (apps/web/vite.e2e.config.ts reads it), outside the command: no shell reads the path
    env: { NODE_ENV: 'development', E2E_WEB_OUT: join(process.env.E2E_WEB_BUILDS!, project), ...env },
  }
}

const replayPart = e2eReplayPart()
const leftOut = ENGINE === 'webkit' ? [WEBKIT_TWIN] : ENGINE === 'chromium' ? [WEBKIT_TWIN, WEBKIT_ONLY] : []

const projects = [
  { name: 'replay', testMatch: REPLAY_SPEC, testIgnore: leftOut, use: { baseURL: REPLAY_URL }, workers: 1 },
  { name: 'app', testIgnore: [STARTUP_SPEC, RECOVERY_SPEC, LINKED_SPEC, REPLAY_SPEC, ...leftOut] },
  { name: 'startup', testMatch: STARTUP_SPEC, use: { baseURL: STARTUP_URL } },
  // One worker: the relay port (5178) is baked into this project's UI build, so two of its
  // tests at once would collide on it (`--repeat-each 5` failed 4 of 5 with EADDRINUSE).
  { name: 'recovery', testMatch: RECOVERY_SPEC, use: { baseURL: RECOVERY_URL }, workers: 1 },
  { name: 'linked', testMatch: LINKED_SPEC, testIgnore: leftOut, use: { baseURL: LINKED_URL }, workers: 1 },
].filter((p) => (replayPart === 'only' ? p.name === 'replay' : replayPart === 'skip' ? p.name !== 'replay' : true))

/** Each web server, by the project whose `baseURL` it serves */
type WebServer = Exclude<NonNullable<PlaywrightTestConfig['webServer']>, readonly unknown[]>
const servers: [project: string, server: WebServer][] = [
  [
    'app',
    {
      // Every checkout's `pnpm dev` listens there too: `pnpm e2e` (tooling/with-e2e-lock.ts) says to reuse it only when it
      // serves this checkout, outside CI, and refuses any other (#2451). Unset, as for Playwright started by hand: never
      ...BUILT('app', MAIN_URL),
      url: MAIN_URL,
      reuseExistingServer: process.env[REUSE_ENV] === 'true',
      timeout: 60000,
    },
  ],
  [
    'startup',
    {
      // An empty value makes bootstrap treat it as 'absent' — this way even a person who has
      // exported a token in their shell gets the same test
      ...BUILT('startup', STARTUP_URL, { VITE_HOST_TOKEN: '' }),
      url: STARTUP_URL,
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
  [
    'recovery',
    {
      // Must match RECOVERY_TOKEN and RECOVERY_RELAY_PORT in e2e/fixtures/real-host.ts
      ...BUILT('recovery', RECOVERY_URL, { VITE_HOST_TOKEN: 'e2e-recovery-token', VITE_HOST_URL: 'ws://127.0.0.1:5178' }),
      url: RECOVERY_URL,
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
  [
    'linked',
    {
      // Must match LINKED_TOKEN and LINKED_RELAY_PORT in e2e/fixtures/linked-hosts.ts
      ...BUILT('linked', LINKED_URL, { VITE_HOST_TOKEN: 'e2e-linked-token', VITE_HOST_URL: 'ws://127.0.0.1:5180' }),
      url: LINKED_URL,
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
  [
    'replay',
    {
      // Must match REPLAY_TOKEN and REPLAY_RELAY_PORT in e2e/fixtures/replay-host.ts
      ...BUILT('replay', REPLAY_URL, { VITE_HOST_TOKEN: 'e2e-replay-token', VITE_HOST_URL: 'ws://127.0.0.1:5182' }),
      url: REPLAY_URL,
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
]

export default defineConfig({
  // The warm-up must guard mixed runs too: individual twins override the default browser. `pnpm e2e --affected` reads
  // it from Playwright's listing (tooling/e2e-affected.ts), whose projects do not carry their browserName
  metadata: { e2eBrowser: ENGINE ?? 'mixed' },
  testDir: '.',
  // Keep security-diff.spec.ts in the default `pnpm e2e` suite; the separate config is only for isolated local reruns.
  testMatch: /.*\.spec\.ts/,
  timeout: 20000,
  expect: { timeout: 5000 },
  fullyParallel: true,
  // Stops CI from being fooled into "all passed" if a `test.only` was left in and pushed locally
  forbidOnly: !!process.env.CI,
  // In CI a failed test runs once more, and passing then makes it flaky, not green: flaky-report.ts names it on the
  // run (an annotation, the job summary, the `e2e report` artifact) so it gets fixed. Before this, a failed shard ran
  // whole a second time inside its job, about 6 minutes each time; 11 of 100 WebKit shards of the last 20 green full
  // runs did (2026-10-18). Locally a failure stays a failure.
  retries: process.env.CI ? 1 : 0,
  // build.yml names its reporters on the command line, flaky-report.ts among them
  reporter: [['list'], ['./flaky-report.ts']],
  // The engine's first page on a machine is slow (WebKit builds its caches): opened here, not in a test (warm-engine.ts)
  globalSetup: './warm-engine.ts',
  // A web server that died and was started again is said as a warning, even in a green run (#651)
  globalTeardown: './web-server-report.ts',
  use: { baseURL: MAIN_URL, trace: 'off', browserName: BROWSER },
  projects,
  // Only the servers of the projects this run plays: a CI shard plays the replay and the rest in two runs (E2E_REPLAY, #2697)
  webServer: servers.filter(([project]) => projects.some((p) => p.name === project)).map(([, server]) => server),
})
