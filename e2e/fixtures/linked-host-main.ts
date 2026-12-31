import { parseArgs } from 'node:util'
import { APP_VERSION, MIN_SUPPORTED_VERSION, PROTOCOL_VERSION } from '@cc/protocol'
import { sweepSecrets } from '../../packages/agent-host/src/dev-services/secret-files.js'
import { Store } from '../../packages/agent-host/src/dev-services/store.js'
import { testHost } from '../../packages/agent-host/src/test-host.js'
import { METHOD_RIGHTS, ROUTES, createRpcHandler } from '../../packages/agent-host/src/rpc.js'
import { TerminalService } from '../../packages/agent-host/src/terminal/terminal.js'
import { CommandRunner } from '../../packages/agent-host/src/terminal/commands.js'
import { HostServer } from '../../packages/agent-host/src/transport/server.js'
import { Links } from '../../packages/agent-host/src/machines/links-registry.js'
import { Router } from '../../packages/agent-host/src/links/router.js'
import { DirectTunnel, SshTunnel, type RemoteSpec } from '../../packages/agent-host/src/links/tunnel.js'
import { storeMirror, storeProjectDeletes, storeProjectOrder, storeRegistry, storeSessionMarks } from '../../packages/agent-host/src/links/stored.js'
import { hostLinkKey } from '../../packages/agent-host/src/transport/link-keys.js'
import { verifierOf } from '../../packages/agent-host/src/lifecycle/serve-credentials.js'
import { scriptedAdapters } from '../../packages/agent-host/src/links/scripted-agent.test-helpers.js'
import { replayAdapters } from '../../packages/agent-host/src/adapters/frames/replay-agent.test-helpers.js'
import { projectsHome } from '../../packages/agent-host/src/projects/project-folder.js'
import { linkedViews } from '../../packages/agent-host/src/miniapps/linked/linked-views.js'
import { Miniapps } from '../../packages/agent-host/src/miniapps/runtime/runtime.js'
import { storeRunLedger } from '../../packages/agent-host/src/miniapps/miniapp-run-ledger.js'
import { runtimeViewSource } from '../../packages/agent-host/src/miniapps/views/miniapp-view-source.js'
import { onMiniappListChanged } from '../../packages/agent-host/src/miniapps/rpc/miniapp-list-events.js'
import { ViewHost } from '../../packages/agent-host/src/miniapps/views/view-host.js'
import { OriginPorts, type PortBook } from '../../packages/agent-host/src/miniapps/views/origin-ports.js'
import { MAIL_TEXTS } from '../../packages/agent-host/src/tools/mail-texts.js'
import { hubSelfId } from '../../packages/agent-host/src/links/self-id.js'

const { values } = parseArgs({
  options: {
    port: { type: 'string' },
    db: { type: 'string' },
    token: { type: 'string' },
    link: { type: 'string' },
    'ssh-links': { type: 'string' },
    'hub-version': { type: 'string' },
    agent: { type: 'string' },
    mail: { type: 'boolean' },
  },
})

const token = values.token!
const HUB_KEY = hostLinkKey('the key of a test hub')
const HUB_ENTRY = { id: 'cccc3333', label: 'hub:e2e', publicKey: HUB_KEY.publicKey.text, created: 1 }
const WINDOW = [{ id: 'bbbb0000', label: 'window', verifier: verifierOf(token), created: 1 }]
const store = new Store(values.db!)
const adapters = values.agent === 'replay' ? replayAdapters() : scriptedAdapters()
const mgr = testHost(store, adapters, (e) => server.broadcast(e), () => null)
const mail = values.mail ? mgr.mail.host({ store, sessions: mgr, hostId: hubSelfId(store), texts: MAIL_TEXTS, push: (e) => server.broadcast(e), sweepSecrets }) : null
mgr.projects.creation.home.set(() => projectsHome(process.platform, process.env.HOME!))
let up = false
const toScreens = (f: Parameters<HostServer['pushTerminal']>[0]) => {
  if (up) server.pushTerminal(f)
}
const terminals = new TerminalService(toScreens)
const commands = new CommandRunner(toScreens)

const link = values.link ? (JSON.parse(values.link) as { id: string; name: string; port: number; token: string }) : null
type SshLink = { id: string; name: string; target: string; remote?: RemoteSpec; configFile?: string }
const sshLinks = values['ssh-links'] ? (JSON.parse(values['ssh-links']) as SshLink[]) : []
const registry = storeRegistry(store)
for (const r of [
  ...(link ? [{ id: link.id, name: link.name, sshTarget: 'direct', remote: { shell: 'posix' as const }, addedAt: Date.now() }] : []),
  ...sshLinks.map((l) => ({ id: l.id, name: l.name, sshTarget: l.target, remote: l.remote ?? { shell: 'posix' as const }, addedAt: Date.now() })),
]) {
  if (!registry.list().some((x) => x.id === r.id)) registry.add(r)
}
function directEndpoint(target: string): { port: number; protocolVersion: number } | null {
  const m = /^direct:(\d+)(?::protocol=(\d+))?$/.exec(target)
  return m ? { port: Number(m[1]), protocolVersion: m[2] ? Number(m[2]) : PROTOCOL_VERSION } : null
}

const hubVersion = values['hub-version']
const links = new Links({
  hub: hubVersion ? { version: hubVersion, protocolVersion: PROTOCOL_VERSION, dev: false } : { version: APP_VERSION, protocolVersion: PROTOCOL_VERSION, dev: true },
  broadcast: (e) => server.broadcast(e),
  terminal: (f) => server.pushTerminal(f),
  mirror: storeMirror(store),
  projectDeletes: storeProjectDeletes(store),
  sessionMarks: storeSessionMarks(store),
  tellPerson: (text) => console.error(`[links] to the person: ${text}`),
  registry,
  hubSelf: () => ({ id: hubSelfId(store), name: 'Hub' }),
  tunnelFor: (record) => {
    const ssh = sshLinks.find((l) => l.id === record.id)
    if (ssh) return new SshTunnel({ target: ssh.target, remote: record.remote, configFile: ssh.configFile, log: (line) => console.error(line) })
    const direct = directEndpoint(record.sshTarget)
    if (direct) {
      return new DirectTunnel(() => ({ v: 1, port: direct.port, hostKey: hostLinkKey(token).publicKey.text, keyId: HUB_ENTRY.id, version: MIN_SUPPORTED_VERSION, protocolVersion: direct.protocolVersion, dataDir: '', hostRunning: true }), HUB_KEY)
    }
    if (!link || record.id !== link.id) {
      return new SshTunnel({ target: record.sshTarget, remote: record.remote, configFile: process.env.CC_LINKED_SSH_CONFIG, log: (line) => console.error(line) })
    }
    return new DirectTunnel(() => ({ v: 1, port: link!.port, hostKey: hostLinkKey(link!.token).publicKey.text, keyId: HUB_ENTRY.id, version: APP_VERSION, protocolVersion: PROTOCOL_VERSION, dataDir: '', hostRunning: true }), HUB_KEY)
  },
  log: (line) => console.error(line),
  retryMs: [300, 2000],
})
mgr.layout.links.set(links)
const allowedOrigins = (process.env.CC_HOST_ALLOWED_ORIGINS ?? '').split(',').filter(Boolean)
const externalApps = new Miniapps({
  projects: () => store.projects.projectRoots(),
  dataRoot: process.env.CC_DATA_DIR!,
  reservedIds: [],
  runs: storeRunLedger(store),
  emitChanged: () => {},
  emitRunsChanged: () => {},
})
externalApps.refresh()
onMiniappListChanged(externalApps, () => {
  if (up) server.broadcast({ type: 'miniapps_changed' })
})
mgr.apps.attachRuntime(externalApps)
let port = 0
const views: ViewHost = new ViewHost({
  allowedOrigins,
  source: runtimeViewSource(externalApps),
  ports: new OriginPorts({
    load: () => {
      const raw = store.settings.appSetting('miniapps.viewPorts')
      return raw ? (JSON.parse(raw) as PortBook) : null
    },
    save: (book) => store.settings.setAppSetting('miniapps.viewPorts', JSON.stringify(book)),
  }),
  hostPort: () => port || null,
  remote: linkedViews((method, params) => router.handle(method, params)),
})
const router: Router = new Router({ routes: ROUTES,
  local: createRpcHandler(mgr, adapters, { terminals, commands, machines: links, externalApps, views, ...(mail ? { mailPerson: mail.person } : {}) }),
  machines: () => links.all(),
  order: storeProjectOrder(store),
  reportsChanged: () => server.broadcast({ type: 'reports_changed' }),
})
const server: HostServer = new HostServer({
  rights: METHOD_RIGHTS,
  port: Number(values.port),
  token,
  fullCredentials: () => ({ full: WINDOW, open: WINDOW, unreadable: null, keys: [HUB_ENTRY], openKeys: [HUB_ENTRY] }),
  allowedOrigins,
  onRpc: router.handle,
  http: views,
})
up = true
port = await server.listen()
links.start()
console.log(JSON.stringify({ ready: true, port }))

const stop = async () => {
  await links.stop()
  await views.dispose()
  await externalApps.dispose()
  terminals.disposeAll()
  commands.disposeAll()
  await mgr.tenure.disposeAll()
  await server.close()
  store.close()
  process.exit(0)
}
process.on('unhandledRejection', (reason) => console.error('[linked-host] unhandled rejection', reason))
process.on('SIGTERM', () => void stop())
process.on('SIGINT', () => void stop())
