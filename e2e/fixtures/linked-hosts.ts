import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { appTemplateDir } from '../../packages/agent-host/src/apps/external/discovery.js'
import { scaffoldApp } from '../../packages/agent-host/src/apps/external/app-template.test-helpers.js'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Store } from '../../packages/agent-host/src/dev-services/store.js'
import { freePort, homeEnv, spawnHost, type SpawnedHost } from './real-host.js'

/**
 * Two hosts for the linked-hosts e2e (#82): a remote and a hub linked to it as machine `m1`
 * (`linked-host-main.ts`). Each has its own temporary data folder, `HOME` and store, so neither
 * the person's data nor their CLI logins are touched. The page reaches the hub through the TCP
 * relay on 5180 (`Relay` in real-host.ts), the address the linked vite server is built with.
 */

export const LINKED_TOKEN = 'e2e-linked-token'
const LINKED_UI_ORIGIN = 'http://127.0.0.1:5179'
export const LINKED_RELAY_PORT = 5180
export const MACHINE = 'm1'

export type Side = { dir: string; db: string; home: string; project: string }

export function side(name: string): Side {
  const dir = mkdtempSync(join(tmpdir(), `centralu-e2e-linked-${name}-`))
  const s = { dir, db: join(dir, 'data', 'store.db'), home: join(dir, 'home'), project: join(dir, `${name}-project`) }
  mkdirSync(join(dir, 'data'))
  mkdirSync(s.home)
  mkdirSync(s.project)
  return s
}

export type LinkedHost = { port: number } & SpawnedHost

/** `token` and `origin` are those of the UI the page is served from: the linked suite's unless the host is another suite's (the replay's) */
export async function startLinkedHost(s: Side, port: number, link?: { port: number }, opts: { hubVersion?: string; agent?: 'replay'; token?: string; origin?: string } = {}): Promise<LinkedHost> {
  const args = ['--import', 'tsx', 'e2e/fixtures/linked-host-main.ts', '--port', String(port), '--db', s.db, '--token', opts.token ?? LINKED_TOKEN]
  if (link) args.push('--link', JSON.stringify({ id: MACHINE, name: 'Remote box', port: link.port, token: LINKED_TOKEN }))
  if (opts.hubVersion) args.push('--hub-version', opts.hubVersion)
  if (opts.agent) args.push('--agent', opts.agent)
  // What the host starts (the tool probes `agents.detect` runs, with the home in `s`) is waited for before `s` is removed (#368)
  const env = { CC_DATA_DIR: join(s.dir, 'data'), ...homeEnv(s.home), CC_HOST_ALLOWED_ORIGINS: opts.origin ?? LINKED_UI_ORIGIN }
  return { port, ...(await spawnHost(args, env, 'linked host')) }
}

export type LinkedPair = { hub: LinkedHost; remote: LinkedHost; hubSide: Side; remoteSide: Side; remotePort: number; cleanup(): Promise<void> }

/**
 * Seeds both stores, then starts the remote and the hub linked to it. `link: false` starts the hub with no link, for a
 * test that adds the machine through the UI (`direct:<remotePort>`, linked-host-main.ts); `hubVersion` makes the hub a
 * release of that version, so it compares versions with the machine (plan §4).
 */
export async function startPair(opts: { link?: boolean; hubVersion?: string; apps?: boolean } = {}): Promise<LinkedPair> {
  const hubSide = side('hub')
  const remoteSide = side('remote')
  for (const [s, id, name] of [
    [hubSide, 'p-hub', 'hub-project'],
    [remoteSide, 'p-remote', 'remote-project'],
  ] as const) {
    const store = new Store(s.db)
    try {
      // Trusted: no session starts in a project that is not (#2643), nor does an app run there
      store.projects.addProject({ id, path: s.project, name, trusted: true })
    } finally {
      store.close()
    }
  }
  if (opts.apps) seedApps(hubSide, remoteSide)
  const remotePort = await freePort()
  const remote = await startLinkedHost(remoteSide, remotePort)
  const hub = await startLinkedHost(hubSide, await freePort(), opts.link === false ? undefined : { port: remotePort }, { hubVersion: opts.hubVersion })
  const pair: LinkedPair = {
    hub,
    remote,
    hubSide,
    remoteSide,
    remotePort,
    async cleanup() {
      await pair.hub.kill()
      // The remote a test restarted (`restartRemote`), not the first one
      await pair.remote.kill()
      rmSync(hubSide.dir, { recursive: true, force: true })
      rmSync(remoteSide.dir, { recursive: true, force: true })
    },
  }
  return pair
}

/**
 * Apps from the template (a real `node` process each, remote-hub.md §11): on the remote, a project app with the default
 * opaque origin (`board`), one that asks for its own origin (`board-own`), and a user-folder app (`notes`); on the hub, a
 * user-folder `notes` of its own, so the two machines' apps of one id stand side by side.
 */
function seedApps(hub: Side, remote: Side): void {
  const app = (dir: string, id: string, name: string, origin?: 'app') => {
    mkdirSync(dirname(dir), { recursive: true })
    scaffoldApp(appTemplateDir(), dir, { id, name, description: `${name} for the linked-hosts e2e` })
    if (!origin) return
    const file = join(dir, 'centralu.app.json')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), view: { origin } }, null, 2))
  }
  app(join(remote.project, '.centralu', 'apps', 'board'), 'board', 'Remote board')
  app(join(remote.project, '.centralu', 'apps', 'board-own'), 'board-own', 'Remote own origin', 'app')
  app(join(remote.dir, 'data', 'apps', 'notes'), 'notes', 'Remote notes')
  app(join(hub.dir, 'data', 'apps', 'notes'), 'notes', 'Hub notes')
}

/** Starts the remote host again on its own store and port, after a test stopped it (the machine comes back) */
export async function restartRemote(pair: LinkedPair): Promise<void> {
  pair.remote = await startLinkedHost(pair.remoteSide, pair.remotePort)
}
