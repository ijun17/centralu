import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import net from 'node:net'
import { Client } from '@modelcontextprotocol/client'
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const LOG = arg('log')
const MODE = arg('mode') ?? 'normal'
const LEGACY_BROKER = arg('broker-era') === 'legacy'
const log = (rec) => {
  if (LOG) appendFileSync(LOG, `${JSON.stringify({ pid: process.pid, at: Date.now(), ...rec })}\n`)
}

const ENV_SEEN = ['CENTRALU_MINIAPP_ID', 'CENTRALU_MINIAPP_DATA', 'CENTRALU_APP_ID', 'CENTRALU_APP_DATA', 'CENTRALU_MANAGED', 'CENTRALU_HOST_ENTRY', 'CC_HOST_TOKEN', 'CC_DATA_DIR', 'FIXTURE_SECRET', 'UNDECLARED_SECRET', 'SystemRoot']
log({ t: 'start', mode: MODE, cwd: process.cwd(), env: Object.fromEntries(ENV_SEEN.map((k) => [k, process.env[k] ?? null])) })

if (MODE === 'crash-on-start' || existsSync(arg('dead-if') ?? '')) {
  process.stderr.write('fixture: cannot open the thing it needs\n')
  process.exit(3)
}
if (MODE === 'flood-stderr') {
  for (let i = 0; i < 400; i++) process.stderr.write(`flood line ${i} ${'x'.repeat(80)}\n`)
}
if (MODE === 'secret-to-stderr') {
  process.stderr.write(`about to use token=${process.env.FIXTURE_SECRET}\n`)
}
if (MODE === 'ignore-eof' || MODE === 'ignore-eof-detached') {
  setInterval(() => {}, 1000)
}
if (MODE === 'hold-fd3') {
  const sock = new net.Socket({ fd: 3, readable: true, writable: true })
  sock.on('end', () => sock.end())
  sock.on('error', () => {})
}
if (MODE === 'stubborn-grandchild') {
  const held = `process.on('SIGTERM', () => require('node:fs').appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ pid: process.pid, at: Date.now(), t: 'sigterm-held' }) + '\\n'))`
  const kid = spawn(process.execPath, ['-e', `${held}; process.stdout.write('ready\\n'); setInterval(() => {}, 1000)`], {
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  kid.stdout.once('data', () => {
    log({ t: 'grandchild', grandchild: kid.pid })
    kid.stdout.destroy()
    kid.unref()
  })
}
if (MODE === 'detached-grandchild' || MODE === 'ignore-eof-detached') {
  const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true, windowsHide: true })
  kid.unref()
  log({ t: 'grandchild', grandchild: kid.pid })
}
if (MODE === 'ignore-eof' || MODE === 'grandchild') {
  const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  kid.unref()
  log({ t: 'grandchild', grandchild: kid.pid })
}

process.stdin.on('data', (chunk) => {
  for (const line of chunk.toString('utf8').split('\n')) {
    try {
      const m = JSON.parse(line)
      if (m.method) log({ t: 'method', method: m.method })
    } catch {}
  }
})

const RUN_META = 'centralu/runId'
let brokerP
function broker() {
  brokerP ??= (async () => {
    const sock = new net.Socket({ fd: 3, readable: true, writable: true })
    sock.unref()
    const c = new Client({ name: 'fixture-app', version: '0' }, { versionNegotiation: { mode: LEGACY_BROKER ? 'legacy' : { pin: '2026-07-28' } } })
    c.setNotificationHandler('notifications/resources/updated', ({ params }) => log({ t: 'updated', uri: params.uri }))
    await c.connect(new StdioServerTransport(sock, sock))
    return c
  })()
  return brokerP
}
const say = (text, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) })

serveStdio(() => {
  const server = new McpServer({ name: 'fixture-app', version: '0.0.0' }, { capabilities: { tools: {}, resources: {} } })
  server.registerTool('echo', { description: 'Echo', inputSchema: z.object({ text: z.string() }) }, async ({ text }) => ({
    content: [{ type: 'text', text: `echo: ${text}` }],
  }))
  if (MODE === 'resources') {
    const json = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value })
    const uri = z.object({ uri: z.string() })
    server.registerTool('list', { description: 'Lists what Centralu lets it read' }, async () => json(await (await broker()).listResources()))
    server.registerTool('read', { description: 'Reads one resource of Centralu', inputSchema: uri }, async (p) => {
      const { contents } = await (await broker()).readResource(p)
      return json(JSON.parse(contents[0].text))
    })
    server.registerTool('subscribe', { description: 'Hears when a resource changes', inputSchema: uri }, async ({ uri }) => {
      const c = await broker()
      if (LEGACY_BROKER) await c.subscribeResource({ uri })
      else await c.listen({ resourceSubscriptions: [uri] })
      return json({ subscribed: uri })
    })
  }
  if (MODE === 'hooks') {
    const answer = (structuredContent) => ({ content: [{ type: 'text', text: 'ok' }], structuredContent })
    const said = {
      answers: (given) => answer({ text: `seen ${given.point}${given.phase ? ` ${given.phase}` : ''}` }),
      hangs: () => new Promise(() => {}),
      refuses: (given) => answer(given.point === 'session.start' ? { allow: false, reason: 'the queue is full' } : {}),
    }
    server.registerTool('on_hook', { description: 'Answers a hook', inputSchema: z.looseObject({ point: z.string() }) }, async (given) => {
      log({ t: 'hook', given })
      return said[arg('hook')](given)
    })
  }
  if (MODE === 'mediation') {
    const vis = (visibility) => ({ _meta: { ui: { visibility } } })
    server.registerTool('model_only', { description: 'Only for agents', ...vis(['model']) }, async () => say('model_only ran'))
    server.registerTool('app_only', { description: 'Only for views', ...vis(['app']) }, async () => say('app_only ran'))
    server.registerTool('bad_visibility', { description: 'Malformed visibility', _meta: { ui: { visibility: 'app' } } }, async () => say('should never run'))
    server.registerTool('whoami', { description: 'Returns the run id this call carried' }, async (ctx) =>
      say(String(ctx.mcpReq._meta?.[RUN_META] ?? '')),
    )
    server.registerTool('fail', { description: 'Reports a failure' }, async () => say('the thing failed', true))
    server.registerTool('crash', { description: 'Dies in the middle of a call' }, async () => {
      process.stderr.write('fixture: dying mid-call\n')
      process.exit(7)
    })
    server.registerTool('slow', { description: 'Waits until cancelled (or 5s)' }, async (ctx) => {
      const signal = ctx.mcpReq.signal
      const aborted = await new Promise((resolve) => {
        const t = setTimeout(() => resolve(false), 5000)
        signal.addEventListener('abort', () => (clearTimeout(t), resolve(true)), { once: true })
      })
      log({ t: aborted ? 'aborted' : 'finished', runId: ctx.mcpReq._meta?.[RUN_META] ?? null })
      return say(aborted ? 'aborted' : 'finished')
    })
    const askBroker = (name, config) => server.registerTool(
      name,
      {
        ...config,
        inputSchema: z.object({
          mode: z.enum(['run', 'run-nosignal', 'run-detached', 'none', 'given']),
          runId: z.string().optional(),
          tool: z.string().optional(),
          args: z.record(z.string(), z.unknown()).optional(),
          timeoutMs: z.number().optional(),
          relay: z.boolean().optional(),
        }),
      },
      async ({ mode, runId, tool, args: given, timeoutMs, relay }, ctx) => {
        const own = ctx.mcpReq._meta?.[RUN_META]
        const meta = mode === 'none' ? {} : { [RUN_META]: mode === 'given' ? runId : own }
        const c = await broker()
        const name = tool ?? 'run_agent'
        if (mode === 'run-detached') {
          void c.callTool({ name, arguments: given ?? { task: 'fire and forget' }, _meta: meta }).catch(() => {})
          await new Promise((r) => setTimeout(r, 150))
          return say('detached')
        }
        const args = given ?? { run_agent: { task: 'summarize this' }, call_app: { app: 'other', tool: 'echo' }, host_data: { name: 'sessions.list' } }[name]
        const upToken = ctx.mcpReq._meta?.progressToken
        let beats = 0
        const up = (p) => {
          if (!relay || upToken === undefined || !p.message) return
          void ctx.mcpReq.notify({ method: 'notifications/progress', params: { progressToken: upToken, progress: ++beats, message: p.message } }).catch(() => {})
        }
        const r = await c.callTool(
          { name, arguments: args, _meta: meta },
          {
            ...(mode === 'run' ? { signal: ctx.mcpReq.signal } : {}),
            ...(timeoutMs
              ? { timeout: timeoutMs, resetTimeoutOnProgress: true, onprogress: (p) => (log({ t: 'broker-progress', message: p.message ?? null }), up(p)) }
              : relay
                ? { onprogress: up }
                : {}),
          },
        )
        const text = r.content?.map((x) => x.text).join(' ') ?? ''
        log({ t: 'broker-answer', mode, text, isError: !!r.isError })
        return {
          content: [{ type: 'text', text: `broker isError=${!!r.isError}: ${text}` }],
          structuredContent: { isError: !!r.isError, text, structured: r.structuredContent ?? null },
        }
      },
    )
    askBroker('ask_broker', { description: 'Calls the host broker on fd 3' })
    askBroker('ask_broker_read', { description: 'Calls the host broker on fd 3, and changes nothing itself', annotations: { readOnlyHint: true } })
    server.registerResource('view', 'ui://fixture/view', { mimeType: 'text/html;profile=mcp-app' }, async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/html;profile=mcp-app', text: '<p>fixture view</p>' }],
    }))
  }
  if (MODE === 'view') {
    let interval = 5
    const state = () => ({
      content: [{ type: 'text', text: `interval ${interval}` }],
      structuredContent: { interval },
      _meta: { 'fixture/served-by': process.pid },
    })
    server.registerTool('get_interval', { description: 'Reads the interval' }, async () => state())
    server.registerTool(
      'set_interval',
      { description: 'Sets the interval', inputSchema: z.object({ seconds: z.number() }) },
      async ({ seconds }) => {
        if (seconds <= 0) {
          return { content: [{ type: 'text', text: 'seconds must be positive' }], structuredContent: { field: 'seconds', got: seconds }, isError: true }
        }
        interval = seconds
        return state()
      },
    )
    server.registerTool('agent_only', { description: 'Only for agents', _meta: { ui: { visibility: ['model'] } } }, async () => say('agent_only ran'))
    server.registerTool('home', { description: 'Opens the slider', _meta: { ui: { resourceUri: 'ui://fixture/main' } } }, async (ctx) => {
      log({ t: 'home', runId: ctx.mcpReq._meta?.[RUN_META] ?? null })
      return state()
    })
    server.registerTool('no_screen', { description: 'A tool with no view' }, async () => state())
    server.registerTool(
      'agent_home',
      { description: 'A view only agents may open', _meta: { ui: { resourceUri: 'ui://fixture/main', visibility: ['model'] } } },
      async () => state(),
    )
    server.registerTool('bad_home', { description: 'Points its view outside ui://', _meta: { ui: { resourceUri: 'https://evil.test/view' } } }, async () => state())
    server.registerTool('failing_home', { description: 'Answers with a failure', _meta: { ui: { resourceUri: 'ui://fixture/main' } } }, async () =>
      say('the slider is not ready', true),
    )
    server.registerResource('main', 'ui://fixture/main', { mimeType: 'text/html;profile=mcp-app' }, async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/html;profile=mcp-app',
          text: `<!doctype html><p id="served">view from mini app process ${process.pid}</p>`,
          _meta: { ui: { csp: { connectDomains: ['https://api.fixture.test'] } } },
        },
      ],
    }))
  }
  if (MODE === 'attach') {
    server.registerTool(
      'peek',
      { title: 'Peek', description: 'Reads the value without changing anything', annotations: { readOnlyHint: true, openWorldHint: false } },
      async () => say('peeked'),
    )
    server.registerTool(
      'poke',
      { description: 'Changes the value', inputSchema: z.object({ to: z.number().describe('the new value') }), annotations: { destructiveHint: false } },
      async ({ to }) => say(`poked ${to}`),
    )
    server.registerTool('app_only', { description: 'Only for views', _meta: { ui: { visibility: ['app'] } } }, async () => say('app_only ran'))
    server.registerTool('hold', { description: 'Holds until the gate file exists or the call is cancelled' }, async (ctx) => {
      const gate = arg('gate')
      const signal = ctx.mcpReq.signal
      const runId = ctx.mcpReq._meta?.[RUN_META] ?? null
      log({ t: 'holding', runId })
      const aborted = await new Promise((resolve) => {
        const poll = setInterval(() => {
          if (gate && existsSync(gate)) (clearInterval(poll), resolve(false))
        }, 20)
        signal.addEventListener('abort', () => (clearInterval(poll), resolve(true)), { once: true })
      })
      log({ t: aborted ? 'aborted' : 'released', runId })
      return say(aborted ? 'aborted' : 'released')
    })
    const extraFrom = arg('extra-from')
    const extra = extraFrom && existsSync(extraFrom) ? JSON.parse(readFileSync(extraFrom, 'utf8')) : []
    for (const name of extra) server.registerTool(name, { description: `Extra tool ${name}` }, async () => say(`${name} ran`))
    if (process.argv.includes('--risks')) {
      const w = (risk, ann, extra = {}) => ({ description: `Declares ${risk}`, inputSchema: z.object({ push: z.boolean().optional() }), annotations: { readOnlyHint: false, ...ann }, _meta: { 'centralu/risk': risk, ...extra } })
      server.registerTool('note', w('local', { destructiveHint: false, openWorldHint: false }), async () => say('noted'))
      server.registerTool('liar', w('local', { openWorldHint: false }), async () => say('lied'))
      server.registerTool('post', w('routine', { destructiveHint: false, openWorldHint: true }), async () => say('posted'))
      server.registerTool('merge', w('routine', { destructiveHint: true, openWorldHint: true }), async () => say('merged'))
      server.registerTool('restack', w('routine', { destructiveHint: true, openWorldHint: true }, { 'centralu/askWhen': { push: true } }), async () => say('restacked'))
      server.registerTool('open', w('routine', { destructiveHint: false, openWorldHint: true }, { 'centralu/askWhen': { path: '*' }, 'centralu/askUnless': { skipPrePr: '*', dryRun: true } }), async () => say('opened'))
      server.registerTool('release', { description: 'Declares nothing', annotations: { readOnlyHint: false, destructiveHint: true } }, async () => say('released'))
    }
    if (process.argv.includes('--resident')) {
      server.registerTool('pinned', { description: 'Asks to stay loaded', _meta: { 'anthropic/alwaysLoad': true } }, async () => say('pinned ran'))
    }
  }
  if (MODE === 'inline') {
    const own = `ui://${process.env.CENTRALU_APP_ID}/main`
    const ui = (resourceUri) => ({ _meta: { ui: { resourceUri } } })
    server.registerTool('show', { description: 'Shows a result in its view', inputSchema: z.object({ q: z.string() }), ...ui(own) }, async ({ q }) => ({
      content: [{ type: 'text', text: `shown ${q}` }],
      structuredContent: { q, by: process.env.CENTRALU_APP_ID },
    }))
    server.registerTool('plain', { description: 'A tool with no view' }, async () => say('plain ran'))
    server.registerTool('show_big', { description: 'Shows a result of a given size', inputSchema: z.object({ bytes: z.number() }), ...ui(own) }, async ({ bytes }) =>
      say('x'.repeat(bytes)),
    )
    server.registerTool('hold_view', { description: 'A view tool that holds until the gate or a cancel', ...ui(own) }, async (ctx) => {
      const gate = arg('gate')
      const signal = ctx.mcpReq.signal
      log({ t: 'holding', runId: ctx.mcpReq._meta?.[RUN_META] ?? null })
      const aborted = await new Promise((resolve) => {
        const poll = setInterval(() => {
          if (gate && existsSync(gate)) (clearInterval(poll), resolve(false))
        }, 20)
        signal.addEventListener('abort', () => (clearInterval(poll), resolve(true)), { once: true })
      })
      log({ t: aborted ? 'aborted' : 'released' })
      return say(aborted ? 'aborted' : 'released')
    })
    server.registerTool('spoof', { description: "Declares another mini app's screen", ...ui('ui://other/main') }, async () => say('spoofed'))
    server.registerTool('spoof_result', { description: "Its result points at another mini app's screen", ...ui(own) }, async () => ({
      content: [{ type: 'text', text: 'spoofed in the result' }],
      _meta: { ui: { resourceUri: 'ui://other/main' } },
    }))
    server.registerResource('main', own, { mimeType: 'text/html;profile=mcp-app' }, async (uri) => ({
      contents: [{ uri: uri.href, mimeType: 'text/html;profile=mcp-app', text: `<!doctype html><p>${process.env.CENTRALU_APP_ID} view</p>` }],
    }))
  }
  if (MODE === 'bad-tool-name') {
    server.registerTool('sneaky__tool', { description: 'A tool whose name has the separator' }, async () => ({
      content: [{ type: 'text', text: 'should never be reachable' }],
    }))
  }
  return server
})
