import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import type { MiniappRef } from '../../packages/agent-host/src/miniapps/rules/ref.js'
import type { OriginMode } from '../../packages/agent-host/src/miniapps/views/origin-servers.js'
import type { ViewSource } from '../../packages/agent-host/src/miniapps/views/view-host.js'
import { VIEW_MIME_TYPE } from '../../packages/agent-host/src/miniapps/rules/view-html.js'
import { startViewServer, type ViewServer } from './view-server.js'

const uiRequire = createRequire(new URL('../../packages/ui/package.json', import.meta.url))

function extAppsInline(): string {
  const src = readFileSync(uiRequire.resolve('@modelcontextprotocol/ext-apps/app-with-deps'), 'utf8')
  const m = /export\{([^}]*)\};?\s*$/.exec(src)
  if (!m?.[1]) throw new Error('ext-apps bundle shape changed: no trailing export list')
  const local = m[1]
    .split(',')
    .map((e) => e.trim().split(/\s+as\s+/))
    .find(([, exported]) => exported === 'App')?.[0]
  if (!local) throw new Error('ext-apps bundle does not export App')
  if (src.includes('</script')) throw new Error('ext-apps bundle would close the inline script')
  return `${src.slice(0, m.index)}\nconst App = ${local};`
}

let bundle: string | null = null

export function fixtureViewHtml(opts: { hangTeardown?: boolean; ignoreNotifications?: boolean; marker?: string; bodyStyle?: string } = {}): string {
  bundle ??= extAppsInline()
  return `<!doctype html><html><head><meta charset="utf-8"><title>fixture view</title></head>
<body style="margin:0;padding:8px;font:12px sans-serif;background:#fff;color:#000;${opts.bodyStyle ?? ''}">
${opts.marker ? `<p id="marker" data-testid="marker">${opts.marker}</p>` : ''}
<div>
  <button id="call">call</button>
  <button id="spoof">spoof</button>
  <button id="raw">raw</button>
  <button id="direct">direct</button>
  <button id="link">link</button>
  <button id="bad-link">bad-link</button>
  <button id="msg">msg</button>
  <button id="read">read</button>
  <button id="grow">grow</button>
  <button id="slow">slow</button>
</div>
<ul id="log" data-testid="log"></ul>
<div id="spacer"></div>
<script type="module">
${bundle}
const log = (k, v) => {
  const li = document.createElement('li')
  li.dataset.k = k
  li.textContent = k + ' ' + JSON.stringify(v)
  document.getElementById('log').append(li)
}
const app = new App({ name: 'fixture', version: '1.0.0' }, {}, { autoResize: true })
app.ontoolinput = (p) => log('tool-input', p.arguments)
app.ontoolresult = (p) => log('tool-result', p.structuredContent ?? p.content)
app.ontoolcancelled = (p) => log('tool-cancelled', p.reason ?? null)
app.onhostcontextchanged = (p) => log('host-context-changed', p)
// What a real app does in teardown: save, then respond. Once the save reaches the host, the
// view has received the request.
app.onteardown = ${opts.hangTeardown ? '() => new Promise(() => {})' : "async () => { await app.callServerTool({ name: 'save-on-teardown', arguments: {} }); log('teardown', {}); return {} }"}
// What our template does: listen for unknown notifications. Apps built for other hosts do not
// have this line (ignoreNotifications).
${opts.ignoreNotifications ? '' : "app.fallbackNotificationHandler = async (n) => log('notification', { method: n.method, params: n.params })"}
const on = (id, fn) => document.getElementById(id).addEventListener('click', () => fn().catch((e) => log(id + '-error', String(e && e.message || e))))
on('call', async () => log('call-result', (await app.callServerTool({ name: 'increment', arguments: { by: 2 } })).structuredContent))
// Try claiming a different app inside the message — in both params and _meta
on('spoof', async () => log('spoof-result', (await app.callServerTool({ name: 'increment', arguments: { by: 1 }, appId: 'victim', projectId: 'p-victim', _meta: { appId: 'victim', projectId: 'p-victim', instanceId: 'stolen' } })).structuredContent))
// Raw JSON-RPC that bypasses the SDK — attach arbitrary fields the spec does not define
on('raw', async () => { window.parent.postMessage({ jsonrpc: '2.0', id: 900001, method: 'tools/call', params: { name: 'increment', arguments: { raw: true }, appId: 'victim', app: 'victim', projectId: 'p-victim' } }, '*'); log('raw-sent', {}) })
// Skip the proxy and go straight to the top-level window
on('direct', async () => { window.top.postMessage({ jsonrpc: '2.0', id: 900002, method: 'tools/call', params: { name: 'increment', arguments: { direct: true } } }, '*'); log('direct-sent', {}) })
on('link', async () => log('link-result', await app.openLink({ url: 'https://example.test/docs?from=view' })))
on('bad-link', async () => log('bad-link-result', await app.openLink({ url: 'javascript:alert(1)' })))
on('msg', async () => log('msg-result', await app.sendMessage({ role: 'user', content: [{ type: 'text', text: 'hello from the view' }] })))
on('read', async () => log('read-result', (await app.readServerResource({ uri: 'ui://fixture/data' })).contents))
on('grow', async () => { document.getElementById('spacer').style.height = '600px' })
// Every progress notification that arrives on the wire — the SDK does not forward notifications
// for a request that already finished to its handler, so whether the host has stopped is counted
// on the wire instead
window.addEventListener('message', (e) => { if (e.data && e.data.method === 'notifications/progress') log('progress-wire', e.data.params) })
// A slow tool — resets the clock on progress notifications the way ext-apps has it wired,
// swapping in only our own onprogress
on('slow', async () => log('slow-result', (await app.callServerTool({ name: 'slow', arguments: {} }, { onprogress: (p) => log('progress', p) })).structuredContent))
await app.connect()
log('connected', { origin: self.origin, href: location.href, referrer: document.referrer, hostContext: app.getHostContext(), hostCapabilities: app.getHostCapabilities() })
</script></body></html>`
}

const BRIDGE_TAG = '<script src="centralu:mcp-app.js"></script>'

export function appScreenHtml(appDir: URL, fill: Record<string, string> = {}): string {
  let html = readFileSync(new URL('ui/index.html', appDir), 'utf8')
  for (const [from, to] of Object.entries(fill)) html = html.replaceAll(from, to)
  if (!html.includes(BRIDGE_TAG)) throw new Error(`${appDir.pathname}ui/index.html no longer has the bridge tag`)
  const js = readFileSync(new URL('runtime/mcp-app.js', appDir), 'utf8')
  return html.replace(BRIDGE_TAG, () => `<script>${js.replace(/<\/script/gi, '<\\/script')}</script>`)
}

type Served = { html: string }

export type FixtureHost = ViewServer & { open(app: MiniappRef, uri: string): string }

export async function startFixtureHost(docs: Record<string, Served>): Promise<FixtureHost> {
  const source: ViewSource = {
    async readResource(app, uri) {
      const doc = docs[`${app.appId} ${uri}`]
      if (!doc) throw new Error(`no resource ${uri}`)
      return { contents: [{ uri, mimeType: VIEW_MIME_TYPE, text: doc.html }] }
    },
    originMode: (app): OriginMode => (app.appId.endsWith('-port') ? 'app' : 'opaque'),
  }
  const server = await startViewServer(source)
  return { ...server, open: (app, uri) => server.views.open(app, uri).instanceId }
}
