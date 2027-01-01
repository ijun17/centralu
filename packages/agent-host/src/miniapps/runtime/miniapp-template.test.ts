import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import type { Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { serveBroker, type BrokerHandler } from '../broker/broker.js'
import { Miniapps, resultText, type AgentRunRequest, type MiniappRef } from './runtime.js'
import { miniappTemplateDir } from '../found/discovery.js'
import { scaffoldMiniapp } from './miniapp-template.test-helpers.js'
import { ANSWER_LIMIT } from '../process/large-answer.js'
import { StreamTransport } from '../process/stream-transport.js'
import { fakeBrokerHost, fakeResources, until } from './test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { useWarmProcessTable } from '../../os/process-table.test-helpers.js'

useWarmProcessTable()

const BUILD_SCRIPT = fileURLToPath(new URL('../../../scripts/build-app-runtime.mjs', import.meta.url))

let root = ''
let dataRoot = ''
let projRoot = ''
let rt: Miniapps | null = null

beforeEach(() => {
  root = tempRoot('cc-app-template-')
  dataRoot = join(root, 'data')
  projRoot = join(root, 'proj')
  mkdirSync(dataRoot)
  mkdirSync(projRoot)
})

afterEach(async () => {
  await rt?.dispose()
  rt = null
  await removeTree(root)
})

function scaffold(id: string, name = 'Counter'): string {
  const dir = join(projRoot, '.centralu', 'apps', id)
  mkdirSync(dirname(dir), { recursive: true })
  scaffoldMiniapp(miniappTemplateDir(), dir, { id, name, description: `${name} mini app` })
  return dir
}

function runtime(timing: Record<string, number> = {}, resources = fakeResources()) {
  rt = new Miniapps({
    projects: () => [{ id: 'p1', path: projRoot, trusted: true }],
    dataRoot,
    reservedIds: [],
    resources,
    timing: { idleMs: 60_000, graceMs: 1_000, backoffBaseMs: 20, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000, ...timing },
  })
  rt.refresh()
  return rt
}
const ref = (appId: string): MiniappRef => ({ projectId: 'p1', appId })

const serverUsing = (body: string) => `import { McpServer, serveStdio, z, centralu } from './runtime/centralu-app-runtime.mjs'
${body}
`

function onlyInside(dir: string): string {
  const hook = join(root, 'only-inside.mjs')
  const inside = JSON.stringify(pathToFileURL(join(dir, '/')).href)
  writeFileSync(
    hook,
    `import module from 'node:module'
const inside = ${inside}
const check = (url) => {
  if (url.startsWith('file:') && !url.startsWith(inside)) throw new Error('the app resolved a module outside its folder: ' + url)
}
// registerHooks (Node 22.15) sees require() too; register sees import only
if (module.registerHooks) module.registerHooks({ resolve: (s, c, next) => { const r = next(s, c); check(r.url); return r } })
else module.register('data:text/javascript,' + encodeURIComponent('const inside = ' + JSON.stringify(inside) + '; export async function resolve(s, c, next) { const r = await next(s, c); if (r.url.startsWith("file:") && !r.url.startsWith(inside)) throw new Error("the app resolved a module outside its folder: " + r.url); return r }'))
`,
  )
  return pathToFileURL(hook).href
}

describe('the expanded template starts with node alone', () => {
  it('a clean copy — nothing resolved outside its folder, an environment of PATH alone — answers the tool list and keeps state in the data folder', async () => {
    const dir = scaffold('counter')
    const src = readFileSync(join(dir, 'server.mjs'), 'utf8')
    const bare = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!).filter((s) => !s.startsWith('.') && !s.startsWith('node:'))
    expect(bare).toEqual([])

    const { args } = (JSON.parse(readFileSync(join(dir, 'centralu.miniapp.json'), 'utf8')) as { server: { args: string[] } }).server
    expect(args).toContain('--max-semi-space-size=1')
    const data = join(root, 'app-data')
    const connect = async () => {
      const c = new Client({ name: 'host', version: '0' }, { versionNegotiation: { mode: 'auto' } })
      const transport = new StdioClientTransport({ command: 'node', args: ['--import', onlyInside(dir), ...args], cwd: dir, env: { PATH: process.env.PATH!, CENTRALU_APP_DATA: data }, stderr: 'pipe' })
      let stderr = ''
      transport.stderr?.on('data', (b: Buffer) => (stderr += b.toString()))
      await c.connect(transport).catch((e: Error) => {
        throw new Error(`${e.message}; the mini app's stderr: ${stderr}`)
      })
      return c
    }
    const c = await connect()
    const tools = (await c.listTools()).tools
    expect(tools.map((t) => t.name)).toEqual(['show', 'increment', 'reset'])
    const show = tools.find((t) => t.name === 'show')!
    expect(show._meta).toMatchObject({ ui: { resourceUri: 'ui://counter/index.html' } })
    expect(show.annotations).toMatchObject({ readOnlyHint: true })
    expect(tools.find((t) => t.name === 'reset')!._meta).toMatchObject({ ui: { visibility: ['app'] } })

    const read = await c.readResource({ uri: 'ui://counter/index.html' })
    const html = (read.contents[0] as { text: string }).text
    expect(read.contents[0]!.mimeType).toBe('text/html;profile=mcp-app')
    expect(html).toContain('McpApp')
    expect(html).not.toContain('centralu:mcp-app.js"></script>')
    expect(html).toContain('centralu/notifications/changed')

    expect((await c.callTool({ name: 'increment', arguments: { by: 2 } })).structuredContent).toEqual({ count: 2 })
    await c.close()
    expect(JSON.parse(readFileSync(join(data, 'state.json'), 'utf8'))).toEqual({ count: 2 })
    expect(readdirSync(dir).sort()).toEqual(['.gitattributes', 'AGENTS.md', 'CLAUDE.md', 'centralu.miniapp.json', 'runtime', 'server.mjs', 'ui'])
    const again = await connect()
    expect((await again.callTool({ name: 'show', arguments: {} })).structuredContent).toEqual({ count: 2 })
    await again.close()
  })

  it('the expanded folder fills in the name, marks itself as a build artifact, and keeps the runtime byte for byte', () => {
    const dir = scaffold('notes', 'Team <Notes> "board"')
    const manifest = JSON.parse(readFileSync(join(dir, 'centralu.miniapp.json'), 'utf8'))
    expect(manifest).toMatchObject({ id: 'notes', name: 'Team <Notes> "board"', home: 'show' })
    expect(readFileSync(join(dir, 'ui', 'index.html'), 'utf8')).toContain('<title>Team &lt;Notes&gt; &quot;board&quot;</title>')
    expect(readFileSync(join(dir, 'server.mjs'), 'utf8')).toContain("const UI = 'ui://notes/index.html'")
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toMatch(/^# Team <Notes> "board" — a Centralu mini app/)
    expect(readFileSync(join(dir, '.gitattributes'), 'utf8')).toContain('runtime/** linguist-generated=true -diff')
    for (const f of ['centralu-app-runtime.mjs', 'centralu-app-runtime.mjs.map', 'mcp-app.js', 'THIRD_PARTY_LICENSES.txt']) {
      expect(readFileSync(join(dir, 'runtime', f)).equals(readFileSync(join(miniappTemplateDir(), 'runtime', f)))).toBe(true)
    }
    const leftovers = ['server.mjs', 'AGENTS.md', 'ui/index.html', 'centralu.miniapp.json'].filter((f) => readFileSync(join(dir, f), 'utf8').includes('{{'))
    expect(leftovers).toEqual([])
  })

  it('ships its runtime in one byte a character: a single wider one doubles what Node keeps of the file', () => {
    for (const f of ['centralu-app-runtime.mjs', 'mcp-app.js']) expect(readFileSync(join(miniappTemplateDir(), 'runtime', f), 'utf8')).not.toMatch(/[^\0-\xff]/)
  })

  it.each(['centralu-app-runtime.mjs', 'mcp-app.js'])("ships zod's error texts in English alone: every language is a third of %s or more", (f) => {
    const text = readFileSync(join(miniappTemplateDir(), 'runtime', f), 'utf8')
    expect(text).toContain('Invalid input: expected')
    expect(text).not.toContain('erwartet')
  })

  it('names in its guide the limit the reader keeps for one answer', () => {
    expect(readFileSync(join(miniappTemplateDir(), 'AGENTS.md'), 'utf8')).toContain(`**One answer holds at most ${ANSWER_LIMIT}**`)
  })
})

describe('a broken app states the reason', () => {
  it('a server.mjs that throws while registering tools — the error is recorded on stderr, and the app stops holding that reason', async () => {
    const dir = scaffold('broken')
    writeFileSync(
      join(dir, 'server.mjs'),
      serverUsing(`serveStdio(() => {
  const server = new McpServer({ name: 'broken', version: '0' }, { capabilities: { tools: {} } })
  throw new Error('boom while registering tools')
})`),
    )
    const r = runtime()
    for (let i = 0; i < 3; i++) await expect(r.tools(ref('broken'))).rejects.toThrow(/boom while registering tools/)
    const info = r.list().find((a) => a.appId === 'broken')!
    expect(info.status).toBe('failed')
    expect(info.error).toContain('--- stderr (last lines) ---')
    expect(info.error).toContain('the server could not start — setting up the server threw')
    expect(info.error).toContain('boom while registering tools')
    expect(info.error).toMatch(/server\.mjs:\d+/)
  })

  it('a server.mjs that throws at the top level — the reason is that it ended before it was ready, and that error', async () => {
    const dir = scaffold('toplevel')
    writeFileSync(join(dir, 'server.mjs'), serverUsing(`throw new Error('cannot read my config')`))
    const r = runtime({ maxFailures: 1 })
    await expect(r.tools(ref('toplevel'))).rejects.toThrow(/exited before it was ready/)
    const info = r.list().find((a) => a.appId === 'toplevel')!
    expect(info.status).toBe('failed')
    expect(info.error).toContain('cannot read my config')
  })

  it('even an error inside the bundled runtime is read back under its original file name (source maps)', async () => {
    scaffold('mapped')
    const data = join(dataRoot, 'app-data', 'p1', 'mapped')
    mkdirSync(data, { recursive: true })
    writeFileSync(join(data, 'state.json'), '{ not json')
    const r = runtime({ maxFailures: 1 })
    await expect(r.tools(ref('mapped'))).rejects.toThrow()
    const error = r.list().find((a) => a.appId === 'mapped')!.error!
    expect(error).toContain('is not valid JSON')
    expect(error).toMatch(/vendored[\\/]centralu[\\/]centralu\.mjs:\d+/)
    expect(error).toContain('throw new Error(`centralu.readJson:')
    expect(error).not.toContain('centralu-app-runtime.mjs')
  })
})

describe('the helper', () => {
  it('accepts a screen-less tool too — whether or not it has an input schema', async () => {
    const dir = scaffold('plain')
    writeFileSync(
      join(dir, 'server.mjs'),
      serverUsing(`serveStdio(() => {
  const server = new McpServer({ name: 'plain', version: '0' }, { capabilities: { tools: {} } })
  centralu.tool(server, 'add', { description: 'Add', inputSchema: z.object({ a: z.number(), b: z.number() }), annotations: { readOnlyHint: true } },
    async ({ a, b }) => ({ content: [{ type: 'text', text: String(a + b) }] }))
  centralu.tool(server, 'ping', { description: 'Ping', annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: 'text', text: 'pong' }] }))
  centralu.tool(server, 'inherited', { description: 'What a program it starts gets', annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: 'text', text: String(process.env.MallocSpaceEfficient) }] }))
  return server
})`),
    )
    const r = runtime()
    expect((await r.tools(ref('plain'))).map((t) => t.name)).toEqual(['add', 'ping', 'inherited'])
    const add = await r.call(ref('plain'), 'add', { a: 2, b: 3 }, { kind: 'session', sessionId: 's1' })
    expect([add.status, resultText(add.result!)]).toEqual(['ok', '5'])
    const ping = await r.call(ref('plain'), 'ping', {}, { kind: 'session', sessionId: 's1' })
    expect([ping.status, resultText(ping.result!)]).toEqual(['ok', 'pong'])
    const inherited = await r.call(ref('plain'), 'inherited', {}, { kind: 'session', sessionId: 's1' })
    expect(resultText(inherited.result!)).toBe('undefined')
    const wrong = await r.call(ref('plain'), 'add', { a: 'two', b: 3 }, { kind: 'session', sessionId: 's1' })
    expect(JSON.stringify(wrong)).toContain('expected number, received string')
  })

  const watcher = (body: string) => {
    const dir = scaffold('watcher')
    const manifest = join(dir, 'centralu.miniapp.json')
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), uses: { host: ['sessions.list'] } }))
    writeFileSync(join(dir, 'server.mjs'), serverUsing(body))
  }

  it('centralu.host answers outside a tool call too: work the mini app does on its own reads what it declared', async () => {
    watcher(`const atStart = centralu.host('sessions.list').then(JSON.stringify, (e) => e.message)
serveStdio(() => {
  const server = new McpServer({ name: 'watcher', version: '0' }, { capabilities: { tools: {} } })
  centralu.tool(server, 'seen', { description: 'What it read at its start', annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: 'text', text: await atStart }] }))
  return server
})`)
    const r = runtime({}, fakeResources({ sessions: () => ({ sessions: [{ id: 's7' }] }) }))
    const seen = await r.call(ref('watcher'), 'seen', {}, { kind: 'session', sessionId: 's1' })
    expect(resultText(seen.result!)).toBe('{"sessions":[{"id":"s7"}]}')
  })

  it('centralu.host goes on in a timer that a tool call started, after that call was cancelled', async () => {
    watcher(`let read
serveStdio(() => {
  const server = new McpServer({ name: 'watcher', version: '0' }, { capabilities: { tools: {} } })
  centralu.tool(server, 'watch', { description: 'Starts to watch, and waits', annotations: { readOnlyHint: true } }, async (ctx) => {
    const cancelled = new Promise((done) => ctx.mcpReq.signal.addEventListener('abort', done, { once: true }))
    read = cancelled.then(() => centralu.host('sessions.list')).then(JSON.stringify, (e) => e.message)
    await centralu.host('sessions.list')
    await cancelled
    return { content: [] }
  })
  centralu.tool(server, 'seen', { description: 'What it read since', annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: 'text', text: await read }] }))
  return server
})`)
    let reads = 0
    const r = runtime({}, fakeResources({ sessions: () => (reads++, { sessions: [{ id: 's7' }] }) }))
    const s1 = { kind: 'session' as const, sessionId: 's1' }
    const cancel = new AbortController()
    const watching = r.call(ref('watcher'), 'watch', {}, s1, { signal: cancel.signal })
    await until(() => reads, (n) => n === 1)
    cancel.abort()
    expect((await watching).status).toBe('cancelled')
    expect(resultText((await r.call(ref('watcher'), 'seen', {}, s1)).result!)).toBe('{"sessions":[{"id":"s7"}]}')
  })

  it('centralu.agent relays the desk\'s denial verbatim — in both the tool\'s failure result and stderr (an app that never declared it)', async () => {
    const dir = scaffold('asker')
    writeFileSync(
      join(dir, 'server.mjs'),
      serverUsing(`serveStdio(() => {
  const server = new McpServer({ name: 'asker', version: '0' }, { capabilities: { tools: {} } })
  centralu.tool(server, 'summarize', { description: 'Summarize', inputSchema: z.object({ text: z.string() }), annotations: { readOnlyHint: true } },
    async ({ text }) => ({ content: [{ type: 'text', text: JSON.stringify(await centralu.agent('summarize: ' + text)) }] }))
  centralu.tool(server, 'ask_other', { description: 'Ask another app', annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: 'text', text: String(await centralu.callApp('other', 'echo', { text: 'hi' })) }] }))
  return server
})`),
    )
    const r = runtime()
    const out = await r.call(ref('asker'), 'summarize', { text: 'hello' }, { kind: 'session', sessionId: 's1' })
    expect(out.status).toBe('error')
    expect(resultText(out.result!)).toBe(
      'centralu.agent() failed: run_agent refused: this mini app did not declare "uses": { "agent": … } in its manifest — a mini app may run an agent only if its manifest says so',
    )
    const other = await r.call(ref('asker'), 'ask_other', {}, { kind: 'session', sessionId: 's1' })
    expect(resultText(other.result!)).toContain('centralu.callApp("other", "echo") failed: call_app refused: "other" is not in this mini app\'s "uses.miniapps"')
    const log = readFileSync(join(dataRoot, 'app-logs', 'p1', 'asker.log'), 'utf8')
    expect(log).toContain('[centralu] centralu.agent() failed: run_agent refused: this mini app did not declare')
  })
})

describe('centralu.agent', () => {
  const asker = (id: string, uses: unknown) => {
    const dir = scaffold(id)
    const manifest = JSON.parse(readFileSync(join(dir, 'centralu.miniapp.json'), 'utf8'))
    writeFileSync(join(dir, 'centralu.miniapp.json'), JSON.stringify({ ...manifest, uses }, null, 2))
    writeFileSync(
      join(dir, 'server.mjs'),
      serverUsing(`serveStdio(() => {
  const server = new McpServer({ name: '${id}', version: '0' }, { capabilities: { tools: {} } })
  centralu.tool(server, 'summarize', { description: 'Summarize', inputSchema: z.object({ text: z.string(), tool: z.string().optional(), choices: z.boolean().optional() }), annotations: { readOnlyHint: true } },
    async ({ text, tool, choices }) => {
      const started = await centralu.agent('summarize: ' + text, { ...(tool ? { tool } : {}), ...(choices ? { choices: ['short', 'long'] } : {}) })
      return { content: [{ type: 'text', text: started.mailId }], structuredContent: started }
    })
  centralu.tool(server, 'answers', { description: 'Read the replies', inputSchema: z.object({ mailId: z.string() }), annotations: { readOnlyHint: true } },
    async ({ mailId }) => {
      const read = await centralu.answers(mailId)
      return { content: [{ type: 'text', text: read.state }], structuredContent: read }
    })
  return server
})`),
    )
    return dir
  }

  it('a declaring app\'s request reaches the host, which starts a session with the task (and choices) as its mail; the app has both ids at once', async () => {
    asker('asker', { agent: true })
    const seen: AgentRunRequest[] = []
    const r = runtime()
    r.attachBrokerHost(fakeBrokerHost({ startAgent: async (req) => (seen.push(req), { sessionId: 's-agent', mailId: `m${seen.length}` }) }))
    const plain = await r.call(ref('asker'), 'summarize', { text: 'hello' }, { kind: 'session', sessionId: 's1' })
    expect([plain.status, plain.result!.structuredContent]).toEqual(['ok', { sessionId: 's-agent', mailId: 'm1' }])
    const offered = await r.call(ref('asker'), 'summarize', { text: 'hello', choices: true }, { kind: 'session', sessionId: 's1' })
    expect([offered.status, resultText(offered.result!)]).toEqual(['ok', 'm2'])
    expect(seen.map((q) => [q.app, q.appName, q.tool, q.task, q.choices ?? null])).toEqual([
      [ref('asker'), 'Counter', 'claude', 'summarize: hello', null],
      [ref('asker'), 'Counter', 'claude', 'summarize: hello', ['short', 'long']],
    ])
  })

  it('the app reads the replies to its own mail with no call open, and is refused a mail that is not its own', async () => {
    asker('asker', { agent: true })
    const r = runtime()
    const answers = { state: 'answered', replies: [{ id: 'm2', text: 'Short.', at: 5, choice: { n: 1, text: 'short' } }] }
    const asked: [MiniappRef, string][] = []
    r.attachBrokerHost(fakeBrokerHost({ appAnswers: (app, mailId) => (asked.push([app, mailId]), mailId === 'm1' ? answers : null) }))
    const mine = await r.call(ref('asker'), 'answers', { mailId: 'm1' }, { kind: 'session', sessionId: 's1' })
    expect([mine.status, mine.result!.structuredContent]).toEqual(['ok', answers])
    const other = await r.call(ref('asker'), 'answers', { mailId: 'm9' }, { kind: 'session', sessionId: 's1' })
    expect(resultText(other.result!)).toBe('centralu.answers() failed: answers refused: "m9" is not a mail this mini app sent')
    expect(asked).toEqual([[ref('asker'), 'm1'], [ref('asker'), 'm9']])
  })

  it('refuses a default-agent request clearly while the person has picked no agent', async () => {
    asker('any', { agent: true })
    const r = runtime()
    const startAgent = vi.fn()
    r.attachBrokerHost(fakeBrokerHost({ defaultAgentTool: () => null, startAgent }))
    const out = await r.call(ref('any'), 'summarize', { text: 'x' }, { kind: 'session', sessionId: 's1' })
    expect(out.status).toBe('error')
    expect(resultText(out.result!)).toContain('No agent is picked yet')
    expect(startAgent).not.toHaveBeenCalled()
  })

  it('only tools the declaration allows — true allows only the default agent, a list allows only what it names', async () => {
    asker('any', { agent: true })
    asker('listed', { agent: ['codex'] })
    const tools: string[] = []
    const r = runtime()
    r.attachBrokerHost(fakeBrokerHost({ startAgent: async (req) => (tools.push(req.tool), { sessionId: 's', mailId: `on ${req.tool}` }) }))
    const s1 = { kind: 'session' as const, sessionId: 's1' }
    const byName = await r.call(ref('any'), 'summarize', { text: 'x', tool: 'codex' }, s1)
    expect(resultText(byName.result!)).toContain('run_agent refused: this mini app declared "agent": true, which lets it use the person\'s default agent (claude) only')
    expect(resultText((await r.call(ref('listed'), 'summarize', { text: 'x', tool: 'codex' }, s1)).result!)).toBe('on codex')
    expect(resultText((await r.call(ref('listed'), 'summarize', { text: 'x' }, s1)).result!)).toBe('on codex')
    const outside = await r.call(ref('listed'), 'summarize', { text: 'x', tool: 'claude' }, s1)
    expect(resultText(outside.result!)).toContain('run_agent refused: claude is not in this mini app\'s "uses.agent" (codex)')
    expect(tools).toEqual(['codex', 'codex'])
  })

  const longRun = async (keepaliveMs: number) => {
    const dir = asker('waiter', { agent: true })
    const child = spawn('node', ['server.mjs'], {
      cwd: dir,
      stdio: ['pipe', 'pipe', 'pipe', 'overlapped'],
      env: { PATH: process.env.PATH!, CENTRALU_BROKER_IDLE_MS: '400' },
    })
    const fd3 = child.stdio[3] as Socket
    const slow: BrokerHandler = () => new Promise((resolve) => setTimeout(() => resolve({ content: [{ type: 'text', text: 'started' }], structuredContent: { sessionId: 's', mailId: 'finally done' } }), 1_200))
    const closeBroker = serveBroker(fd3, { openRun: () => new AbortController().signal, note: () => {}, refused: () => {}, busy: () => null, notify: async () => null, answers: () => ({ refused: 'no' }), archive: async () => ({ refused: 'no' }), hostData: async () => ({ content: [] }) }, slow, { keepaliveMs })
    const relayed: unknown[] = []
    try {
      const c = new Client({ name: 'host', version: '0' }, { versionNegotiation: { mode: 'auto' } })
      await c.connect(new StreamTransport(child.stdout!, child.stdin!, { pid: child.pid ?? null }))
      const r = await c.callTool(
        { name: 'summarize', arguments: { text: 'long' }, _meta: { 'centralu/runId': 'run_test' } },
        { onprogress: (p) => relayed.push(p) },
      )
      return { text: resultText(r as never), relayed }
    } finally {
      closeBroker()
      fd3.destroy()
      const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : once(child, 'exit')
      child.kill('SIGKILL')
      await exited
    }
  }

  it('while the host is sending a beat, this waits even past the cap, and relays that beat up to the caller', async () => {
    const { text, relayed } = await longRun(100)
    expect(text).toBe('finally done')
    expect(relayed.length).toBeGreaterThan(3)
  })

  it('a host → app call also survives past its own cap — a beat the helper relays up resets the host\'s timer too', async () => {
    asker('asker', { agent: true })
    const r = runtime({ callTimeoutMs: 800, brokerKeepaliveMs: 100 })
    r.attachBrokerHost(
      fakeBrokerHost({ startAgent: () => new Promise((resolve) => setTimeout(() => resolve({ sessionId: 's', mailId: 'slow but done' }), 2_000)) }),
    )
    const out = await r.call(ref('asker'), 'summarize', { text: 'x' }, { kind: 'session', sessionId: 's1' })
    expect([out.status, out.error, out.result && resultText(out.result)]).toEqual(['ok', null, 'slow but done'])
  })

  it('if the host stays silent, the helper gives up at the cap and states the reason', async () => {
    const { text } = await longRun(60_000)
    expect(text).toMatch(/^centralu\.agent\(\) failed: Centralu said nothing about run_agent for 0\.4s/)
  })
})

describe('the shutdown promise', () => {
  it('even an app that has used the broker once ends when stdin closes — even if the host never closes fd 3', async () => {
    const dir = scaffold('closer')
    writeFileSync(
      join(dir, 'server.mjs'),
      serverUsing(`serveStdio(() => {
  const server = new McpServer({ name: 'closer', version: '0' }, { capabilities: { tools: {} } })
  centralu.tool(server, 'ask', { description: 'Ask', annotations: { readOnlyHint: true } }, async () => {
    try { return { content: [{ type: 'text', text: (await centralu.agent('x')).mailId }] } } catch (e) { return { content: [{ type: 'text', text: e.message }] } }
  })
  return server
})`),
    )
    const child = spawn('node', ['server.mjs'], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe', 'overlapped'], env: { PATH: process.env.PATH! } })
    const fd3 = child.stdio[3] as Socket
    const closeBroker = serveBroker(fd3, { openRun: () => new AbortController().signal, note: () => {}, refused: () => {}, busy: () => null, notify: async () => null, answers: () => ({ refused: 'no' }), archive: async () => ({ refused: 'no' }), hostData: async () => ({ content: [] }) }, async () => ({
      content: [{ type: 'text', text: 'started' }],
      structuredContent: { sessionId: 's', mailId: 'the session started' },
    }))
    let exited = false
    child.on('exit', () => (exited = true))
    try {
      const c = new Client({ name: 'host', version: '0' }, { versionNegotiation: { mode: 'auto' } })
      await c.connect(new StreamTransport(child.stdout!, child.stdin!, { pid: child.pid ?? null }))
      const r = await c.callTool({ name: 'ask', arguments: {}, _meta: { 'centralu/runId': 'run_test' } })
      expect(resultText(r as never)).toBe('the session started')

      child.stdin!.end()
      await until(() => exited, (x) => x)
    } finally {
      closeBroker()
      fd3.destroy()
      if (!exited) child.kill('SIGKILL')
    }
  })
})

describe('the repository\'s own script rebuilds the runtime byte for byte', () => {
  it('the committed runtime = the current source bundled with the version-pinned tool (MIT only)', () => {
    const out = execFileSync(process.execPath, [BUILD_SCRIPT, '--check'], { encoding: 'utf8' })
    expect(out).toContain('up to date')
    const licenses = readFileSync(join(miniappTemplateDir(), 'runtime', 'THIRD_PARTY_LICENSES.txt'), 'utf8')
    const heads = [...licenses.matchAll(/^==== (.+) \((.+)\) ====$/gm)].map((m) => m[2])
    expect(heads.length).toBeGreaterThan(3)
    expect(new Set(heads)).toEqual(new Set(['MIT']))
  })
})
