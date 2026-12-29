import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { TEST_HOST_ENV } from '../packages/agent-host/src/updates/updates.test-helpers.js'
import { agentFence, fencedEnv } from './fixtures/agent-fence.js'
import { seedHeavyStore } from './fixtures/heavy-store.js'
import { freePort } from './fixtures/real-host.js'
import { buildPlainView, memoryOf, plainView, type View } from './plain-view.js'

type Frame = { kind: string; seq?: number; currentSeq?: number; afterSeq?: number }
type Socket = { on(event: string, fn: (data: Buffer, binary: boolean) => void): void; send(data: string | Buffer): void; close(): void; readyState: number }
type Ws = { WebSocketServer: new (o: { port: number; host: string }) => { on(event: 'connection', fn: (page: Socket) => void): void }; WebSocket: new (url: string, o: { origin: string }) => Socket }

const root = fileURLToPath(new URL('../', import.meta.url))
const { WebSocketServer, WebSocket } = createRequire(join(root, 'packages/agent-host/package.json'))('ws') as Ws
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const round = (n: number) => Math.round(n * 10) / 10
const EVENTS_PER_SECOND = 10
const EVENT_SECONDS = 120
const LIKE_A_LARGE_MAC = { JSC_aggressiveHeapThresholdInMB: '1024', __XPC_JSC_aggressiveHeapThresholdInMB: '1024' }

const work = mkdtempSync(join(tmpdir(), 'centralu-plain-memory-'))
const [dataDir, home, ui] = [join(work, 'data'), join(work, 'home'), join(work, 'ui')]
mkdirSync(home)
const seed = seedHeavyStore(dataDir, 'small')
const [hostPort, relayPort, uiPort] = [await freePort(), await freePort(), await freePort()]
const origin = `http://127.0.0.1:${uiPort}`
const token = 'plain-memory'

const built = spawnSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--config', join(root, 'apps/web/vite.config.ts'), '--outDir', ui, '--emptyOutDir', '--logLevel', 'warn'], {
  cwd: root,
  env: { ...process.env, VITE_HOST_TOKEN: token, VITE_HOST_URL: `ws://127.0.0.1:${relayPort}` },
  stdio: 'inherit',
})
if (built.status !== 0) throw new Error('vite build failed')

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' }
const server = createServer((req, res) => {
  const wanted = resolve(ui, '.' + decodeURIComponent(new URL(req.url ?? '/', origin).pathname))
  const file = wanted.startsWith(ui) && existsSync(wanted) && !statSync(wanted).isDirectory() ? wanted : join(ui, 'index.html')
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
  createReadStream(file).pipe(res)
})
await new Promise<void>((r) => server.listen(uiPort, '127.0.0.1', r))

const host = spawn(process.execPath, ['--import', 'tsx', 'packages/agent-host/src/main.ts', '--port', String(hostPort), '--db', join(dataDir, 'store.db'), '--token', token, '--without-user-settings'], {
  cwd: root,
  env: { ...fencedEnv(process.env, agentFence(join(work, 'fence'), home)), CC_DATA_DIR: dataDir, HOME: home, CC_HOST_ALLOWED_ORIGINS: origin, ...TEST_HOST_ENV },
  stdio: ['ignore', 'pipe', 'inherit'],
})
await new Promise<void>((ok, fail) => {
  host.once('exit', (code) => fail(new Error(`the host exited (${code})`)))
  createInterface({ input: host.stdout }).on('line', (line) => line.includes('"ready"') && ok())
})

let inject: (event: Record<string, unknown>) => void = () => {
  throw new Error('the page has no socket yet')
}
new WebSocketServer({ port: relayPort, host: '127.0.0.1' }).on('connection', (page) => {
  let added = 0
  let last = 0
  const upstream = new WebSocket(`ws://127.0.0.1:${hostPort}`, { origin })
  const early: string[] = []
  const up = (text: string) => (upstream.readyState === 1 ? upstream.send(text) : early.push(text))
  upstream.on('open', () => early.splice(0).forEach((text) => upstream.send(text)))
  page.on('message', (data, binary) => (binary ? upstream.send(data) : up(data.toString())))
  upstream.on('message', (data, binary) => {
    if (binary) return page.send(data)
    const text = data.toString()
    const frame = JSON.parse(text) as Frame
    const key = frame.kind === 'event' ? 'seq' : frame.kind === 'hello_ok' ? 'currentSeq' : null
    if (!key || frame[key] === undefined) return page.send(text)
    last = Math.max(last, frame[key] + added)
    page.send(JSON.stringify({ ...frame, [key]: frame[key] + added }))
  })
  page.on('close', () => upstream.close())
  upstream.on('close', () => page.close())
  inject = (event) => {
    added++
    page.send(JSON.stringify({ kind: 'event', seq: ++last, event }))
  }
})

const WAIT = `const until = async (what, f) => { for (let i = 0; i < 600; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 100)) } throw new Error('waited in vain for ' + what + ': ' + document.body.innerText.slice(0, 300)) };`
const one = (id: string) => `document.querySelector('[data-testid="${id}"]')`
const open = (view: View, id: string) =>
  view.run(`${WAIT} await until('the session row', () => ${one(`session-row-${id}`)}); ${one(`session-row-${id}`)}.click(); await until('its rows', () => document.querySelector('[data-testid="chat-stream"] [data-index]')); return true`)
const cpuSeconds = (pid: number) => execFileSync('ps', ['-o', 'time=', '-p', String(pid)]).toString().trim().split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
const facts = (view: View) => view.run(`return document.visibilityState + ', ' + document.querySelectorAll('*').length + ' elements, ' + document.querySelectorAll('[data-testid="chat-stream"] [data-index]').length + ' mounted rows'`)

const program = buildPlainView()
const longId = seed.longSessionId
const lastSeq = seed.sessions.find((s) => s.id === longId)!.lastSeq

const scene = async (name: string, play: (tools: { view: View; send: (event: Record<string, unknown>) => void; row: (event: Record<string, unknown>) => void; read: (when: string) => Promise<void> }) => Promise<void>) => {
  const view = await plainView(program, origin, LIKE_A_LARGE_MAC)
  let seq = lastSeq
  const send = (event: Record<string, unknown>) => inject({ sessionId: longId, ...event })
  const read = async (when: string) => {
    const before = memoryOf(view.pid).mb
    await view.collect()
    await sleep(5_000)
    console.log(`${name} | ${when} | before ${before} | after a full collection ${memoryOf(view.pid).text} | ${String(await facts(view))}`)
  }
  await open(view, longId)
  await sleep(8_000)
  await read('conversation open')
  await play({ view, send, row: (event) => send({ seq: ++seq, ...event }), read })
  await view.close()
}

const calls = async (row: (event: Record<string, unknown>) => void, from: number, count: number) => {
  for (let n = from; n < from + count; n++) {
    row({ type: 'tool_call', callId: `run-${n}`, summary: { tool: 'Bash', title: `pnpm exec vitest run --maxWorkers=4 packages/ui/src/store/file-${n}.test.ts`, paths: [] } })
    row({ type: 'tool_result', callId: `run-${n}`, ok: true, summary: `✓ file-${n}.test.ts `.repeat(80).slice(0, 1_500) })
    if (n % 20 === 19) await sleep(100)
  }
}
const lowMemory = async (read: (when: string) => Promise<void>) => {
  execFileSync('notifyutil', ['-p', 'org.WebKit.lowMemory'])
  await sleep(5_000)
  await read('after the low-memory notice')
}

for (const count of [200, 1_600]) {
  await scene(`one run of ${count} calls`, async ({ view, send, row, read }) => {
    row({ type: 'user_message', text: 'Run them all' })
    send({ type: 'state_change', state: 'working' })
    await calls(row, 0, count)
    row({ type: 'tool_call', callId: 'live', summary: { tool: 'Bash', title: 'pnpm test', paths: [] } })
    await view.run(`${WAIT} await until('the run', () => (${one('chat-stream')}?.textContent ?? '').includes('${count + 1} tool')); return true`)
    await sleep(8_000)
    await read('run there, quiet')
    const idleFrom = cpuSeconds(view.pid)
    await sleep(20_000)
    const idle = (cpuSeconds(view.pid) - idleFrom) / 20
    const seen: number[] = []
    const from = cpuSeconds(view.pid)
    const start = Date.now()
    let events = 0
    for (; Date.now() - start < EVENT_SECONDS * 1_000; events++) {
      send({ type: 'tool_output_delta', callId: 'live', text: ` ✓ test ${events}\n` })
      if (events % (5 * EVENTS_PER_SECOND) === 0) seen.push(memoryOf(view.pid).mb)
      await sleep(1_000 / EVENTS_PER_SECOND)
    }
    const spent = cpuSeconds(view.pid) - from - (idle * (Date.now() - start)) / 1_000
    console.log(`one run of ${count} calls | ${events} events, no forced collection, every 5 s: ${seen.join(' ')} MB | page's CPU: idle ${round(idle * 1_000)} ms a second, ${round((spent * 1_000) / events)} ms an event`)
    await read(`after ${events} events`)
    await lowMemory(read)
  })
}

await scene('a working agent', async ({ view, send, row, read }) => {
  let n = 0
  send({ type: 'state_change', state: 'working' })
  for (const rows of [430, 860, 1_290, 1_720]) {
    const seen: number[] = []
    for (let turn = 0; turn < 10; turn++) {
      row({ type: 'user_message', text: `Go on with part ${n}. ${'Look at the rest as well. '.repeat(8)}` })
      await calls(row, n, 20)
      row({ type: 'message_delta', role: 'assistant', messageId: `m-${n}`, text: `**Part ${n}** is done.\n\n- ${'one line of a longer answer, with `code` in it\n- '.repeat(18)}end` })
      await calls(row, n + 20, 20)
      n += 40
      await sleep(1_000)
      seen.push(memoryOf(view.pid).mb)
    }
    await sleep(3_000)
    await read(`${rows} rows more, on the way ${seen.join(' ')}`)
  }
  await open(view, seed.sessions.find((s) => s.id !== longId)!.id)
  await sleep(8_000)
  await read('another conversation open')
  await lowMemory(read)
})

host.removeAllListeners('exit')
host.kill()
process.exit(0)
