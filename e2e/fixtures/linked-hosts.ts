import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { miniappTemplateDir } from '../../packages/agent-host/src/miniapps/found/discovery.js'
import { scaffoldMiniapp } from '../../packages/agent-host/src/miniapps/runtime/miniapp-template.test-helpers.js'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Store } from '../../packages/agent-host/src/dev-services/store.js'
import { freePort, homeEnv, readyHost, type RealHost } from './real-host.js'
import { fromSource, startHostProcess } from '../../tooling/host-process.test-helpers.js'
import { removeTree } from '../../tooling/remove-tree.js'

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

export type LinkedHost = RealHost

export async function startLinkedHost(s: Side, port: number, link?: { port: number }, opts: { hubVersion?: string; agent?: 'replay'; token?: string; origin?: string; mail?: boolean } = {}): Promise<LinkedHost> {
  const args = ['--port', String(port), '--db', s.db, '--token', opts.token ?? LINKED_TOKEN]
  if (link) args.push('--link', JSON.stringify({ id: MACHINE, name: 'Remote box', port: link.port, token: LINKED_TOKEN }))
  if (opts.hubVersion) args.push('--hub-version', opts.hubVersion)
  if (opts.agent) args.push('--agent', opts.agent)
  if (opts.mail) args.push('--mail')
  const env = { ...process.env, CC_DATA_DIR: join(s.dir, 'data'), ...homeEnv(s.home), CC_HOST_ALLOWED_ORIGINS: opts.origin ?? LINKED_UI_ORIGIN }
  return readyHost(startHostProcess({ node: fromSource('e2e/fixtures/linked-host-main.ts'), args, env, what: 'the linked host' }))
}

export type LinkedPair = { hub: LinkedHost; remote: LinkedHost; hubSide: Side; remoteSide: Side; remotePort: number; mail?: boolean; cleanup(): Promise<void> }

export async function startPair(opts: { link?: boolean; hubVersion?: string; apps?: boolean; mail?: boolean } = {}): Promise<LinkedPair> {
  const hubSide = side('hub')
  const remoteSide = side('remote')
  for (const [s, id, name] of [
    [hubSide, 'p-hub', 'hub-project'],
    [remoteSide, 'p-remote', 'remote-project'],
  ] as const) {
    const store = new Store(s.db)
    try {
      store.projects.addProject({ id, path: s.project, name, trusted: true })
    } finally {
      store.close()
    }
  }
  if (opts.apps) seedApps(hubSide, remoteSide)
  const remotePort = await freePort()
  const remote = await startLinkedHost(remoteSide, remotePort, undefined, { mail: opts.mail })
  const hub = await startLinkedHost(hubSide, await freePort(), opts.link === false ? undefined : { port: remotePort }, { hubVersion: opts.hubVersion, mail: opts.mail })
  const pair: LinkedPair = {
    hub,
    remote,
    hubSide,
    remoteSide,
    remotePort,
    mail: opts.mail,
    async cleanup() {
      await pair.hub.kill()
      await pair.remote.kill()
      await removeTree(hubSide.dir)
      await removeTree(remoteSide.dir)
    },
  }
  return pair
}

function seedApps(hub: Side, remote: Side): void {
  const app = (dir: string, id: string, name: string, origin?: 'app') => {
    mkdirSync(dirname(dir), { recursive: true })
    scaffoldMiniapp(miniappTemplateDir(), dir, { id, name, description: `${name} for the linked-hosts e2e` })
    if (!origin) return
    const file = join(dir, 'centralu.miniapp.json')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), view: { origin } }, null, 2))
  }
  app(join(remote.project, '.centralu', 'apps', 'board'), 'board', 'Remote board')
  app(join(remote.project, '.centralu', 'apps', 'board-own'), 'board-own', 'Remote own origin', 'app')
  app(join(remote.project, '.centralu', 'apps', 'notes'), 'notes', 'Remote notes')
  app(join(hub.project, '.centralu', 'apps', 'notes'), 'notes', 'Hub notes')
}

export async function restartRemote(pair: LinkedPair): Promise<void> {
  pair.remote = await startLinkedHost(pair.remoteSide, pair.remotePort, undefined, { mail: pair.mail })
}
