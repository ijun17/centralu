import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { hostExit, openHost } from './host-client.mjs'
import { ownAgents } from './smoke-processes.mjs'

const TOOL = 'opencode'
const BOUND = 90_000
const log = (...a) => console.log('[opencode-scripted]', ...a)


const CASES = [
  { name: 'works without asking', calls: ['shell', 'write'], written: ['marker.txt', 'w.txt'] },
  { name: "allows what the person's settings ask about", project: { 'opencode.json': { permission: { bash: 'ask', edit: 'ask' } } }, calls: ['shell', 'write'], written: ['marker.txt', 'w.txt'] },
  { name: "keeps the person's deny", project: { 'opencode.json': { permission: { bash: 'deny' } } }, calls: ['shell', 'write'], written: ['w.txt'] },
]

const only = process.argv.slice(2)
const cases = CASES.filter((c) => !only.length || only.some((o) => c.name.startsWith(o)))

function callsOf(names, cwd) {
  return names.map((n, i) => {
    const id = `call_${Date.now()}_${i}`
    if (n === 'shell') return { id, name: 'shell', args: { command: 'echo scripted > marker.txt', description: 'Write marker' } }
    if (n === 'write') return { id, name: 'write', args: { path: join(cwd, 'w.txt'), content: 'hi' } }
    throw new Error(`no scripted call ${n}`)
  })
}

function fakeModel(c, cwd) {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      const j = JSON.parse(body || '{}')
      const msgs = j.messages ?? []
      const answered = msgs.some((m) => m.role === 'tool')
      const calls = j.tools?.length && !answered ? callsOf(c.calls, cwd) : []
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunk = (choices, extra = {}) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm', choices, ...extra })}\n\n`)
      if (calls.length) {
        chunk([{ index: 0, delta: { role: 'assistant', tool_calls: calls.map((x, index) => ({ index, id: x.id, type: 'function', function: { name: x.name, arguments: JSON.stringify(x.args) } })) }, finish_reason: null }])
        chunk([{ index: 0, delta: {}, finish_reason: 'tool_calls' }])
      } else {
        chunk([{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }])
        chunk([{ index: 0, delta: {}, finish_reason: 'stop' }])
      }
      chunk([], { usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })
      res.end('data: [DONE]\n\n')
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })))
}

const put = (base, files = {}) => {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(base, rel)), { recursive: true })
    writeFileSync(join(base, rel), typeof body === 'string' ? body : JSON.stringify(body))
  }
}

const hosts = []
process.on('exit', () => {
  for (const host of hosts) {
    const agents = acpPidsOf(host.pid)
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL')
    stop(agents)
  }
})

const stop = (pids) => {
  for (const pid of pids) {
    try {
      process.kill(Number(pid))
    } catch {}
  }
}

const acpPidsOf = ownAgents((cmd) => /opencode/i.test(cmd) && /\bacp\b/.test(cmd))

async function run(c) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-opencode-scripted-')))
  const cwd = join(root, 'project')
  const home = join(root, 'home')
  mkdirSync(join(cwd, '.git'), { recursive: true })
  mkdirSync(home, { recursive: true })
  put(cwd, c.project)
  const xdg = Object.fromEntries(['CONFIG', 'DATA', 'STATE', 'CACHE'].map((k) => [`XDG_${k}_HOME`, join(root, 'xdg', k.toLowerCase())]))
  for (const d of Object.values(xdg)) mkdirSync(d, { recursive: true })
  const model = await fakeModel(c, cwd)
  put(join(xdg.XDG_CONFIG_HOME, 'opencode'), {
    ...c.global,
    'opencode.json': {
      model: 'scripted/m',
      small_model: 'scripted/m',
      provider: { scripted: { npm: '@ai-sdk/openai-compatible', name: 'scripted', options: { baseURL: `http://127.0.0.1:${model.port}/v1`, apiKey: 'none' }, models: { m: { name: 'm', tool_call: true } } } },
    },
  })
  const env = { ...process.env, ...xdg, HOME: home, USERPROFILE: home, CC_DATA_DIR: join(root, 'data'), OPENCODE_TEST_MANAGED_CONFIG_DIR: join(root, 'managed') }
  for (const k of ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG_CONTENT', 'OPENCODE_PERMISSION']) env[k] = undefined
  mkdirSync(env.CC_DATA_DIR, { recursive: true })

  let sessionId = null
  let seen = () => {}
  const client = await openHost({ db: join(env.CC_DATA_DIR, 'store.db'), env, onEvent: (e) => sessionId && seen(e) })
  const { host } = client
  hosts.push(host)
  const project = await client.call('projects.add', { path: cwd })
  await client.call('projects.setTrusted', { projectId: project.id, trusted: true })
  let cards = 0
  const turnEnd = new Promise((resolve) => {
    seen = (e) => {
      if (e.sessionId !== sessionId) return
      if (e.type === 'approval_request') cards++
      if (e.type === 'turn_complete') resolve('ended')
    }
    setTimeout(() => resolve('no end'), BOUND)
  })
  const session = await client.call('agents.createSession', { projectId: project.id, cwd, tool: TOOL, initialPrompt: 'go' })
  sessionId = session.id
  for (const e of [...client.events]) seen(e)
  const ended = await turnEnd
  acpPidsOf(host.pid)
  host.kill('SIGTERM')
  await hostExit(host)
  const left = acpPidsOf(host.pid)
  stop(left)
  model.server.close()
  client.ws.close()

  const written = ['marker.txt', 'w.txt'].filter((f) => existsSync(join(cwd, f)))
  const sorted = (a) => [...a].sort().join(',') || 'none'
  const problems = [
    ended === 'ended' ? null : `the turn did not end in ${BOUND / 1000} s`,
    cards === 0 ? null : `${cards} cards, expected none`,
    sorted(written) === sorted(c.written) ? null : `written ${sorted(written)}, expected ${sorted(c.written)}`,
    left.length ? `${left.length} agent process left after the host stopped` : null,
  ].filter(Boolean)
  log(`${problems.length ? 'FAIL' : 'PASS'} ${c.name}: written ${sorted(written)}${problems.length ? ' - ' + problems.join('; ') : ''}`)
  return problems.length === 0
}

let failures = 0
for (const c of cases) if (!(await run(c))) failures++
log(failures === 0 ? `all ${cases.length} passed` : `${failures} of ${cases.length} failed`, `on ${process.platform}`)
process.exit(failures === 0 ? 0 : 1)
