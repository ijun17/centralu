import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostExit, openHost } from './host-client.mjs'
import { ownAgents } from './smoke-processes.mjs'

const DATA = mkdtempSync(join(tmpdir(), 'cc-opencode-data-'))
const DB = join(DATA, 'store.db')
const TRUSTED = realpathSync(mkdtempSync(join(tmpdir(), 'cc-opencode-cwd-')))
const UNTRUSTED = realpathSync(mkdtempSync(join(tmpdir(), 'cc-opencode-untrusted-')))
const TOOL = 'opencode'
const XDG = Object.fromEntries(['CONFIG', 'DATA', 'STATE', 'CACHE'].map((k) => [`XDG_${k}_HOME`, join(DATA, 'opencode-xdg', k.toLowerCase())]))
for (const dir of Object.values(XDG)) mkdirSync(dir, { recursive: true })
const OPENCODE_LOG = join(XDG.XDG_DATA_HOME, 'opencode', 'log', 'opencode.log')
const log = (...a) => console.log('[opencode]', ...a)

let failures = 0
const check = (ok, label, extra = '') => {
  log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ' - ' + extra : ''}`)
  if (!ok) failures++
}

const hosts = []
process.on('exit', () => {
  for (const host of hosts) {
    const agents = acpPidsOf(host.pid)
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL')
    for (const pid of agents) {
      try {
        process.kill(Number(pid))
      } catch {}
    }
  }
})

async function open() {
  const c = await openHost({ db: DB, env: { ...XDG, CC_DATA_DIR: DATA } })
  hosts.push(c.host)
  const next = c.next
  c.next = (pred, what, ms = 300_000, from) =>
    next(pred, what, ms, from).catch((e) => {
      throw new Error(e.message + openCodeError())
    })
  return c
}

const textOf = (events, sessionId) => events.filter((e) => e.sessionId === sessionId && e.type === 'message_delta').map((e) => e.text).join('')

function openCodeError() {
  if (!existsSync(OPENCODE_LOG)) return ''
  const last = readFileSync(OPENCODE_LOG, 'utf8').split('\n').filter((l) => /level=ERROR/.test(l)).at(-1)
  const said = last?.match(/error\.error="([^"]*)"/)?.[1] ?? last
  return said ? `; OpenCode logged: ${said.slice(0, 200)}` : ''
}

const acpPidsOf = ownAgents((cmd) => /opencode/i.test(cmd) && /\bacp\b/.test(cmd))

const c1 = await open()

const detected = await c1.call('agents.detect', {})
const tool = detected.find((d) => d.name === TOOL)
check(!!tool && tool.installed, 'O1 OpenCode detected and installed', tool?.detail ?? 'not registered')

const untrusted = await c1.call('projects.add', { path: UNTRUSTED })
const refusedTrust = await c1.call('agents.createSession', { projectId: untrusted.id, cwd: UNTRUSTED, tool: TOOL }).then(() => null, (e) => e.message)
check(/trusted projects/.test(refusedTrust ?? ''), 'O2 an untrusted project is refused with the reason', refusedTrust ?? 'it started')
check(acpPidsOf(c1.host.pid).length === 0, 'O2 no agent process was started for a refused launch')

const project = await c1.call('projects.add', { path: TRUSTED })
await c1.call('projects.setTrusted', { projectId: project.id, trusted: true })
const session = await c1.call('agents.createSession', {
  projectId: project.id,
  cwd: TRUSTED,
  tool: TOOL,
  permissionPreset: 'ask',
  initialPrompt: 'Remember the code word: heron. Run the shell command: echo smoke-opencode-1 . Then say done.',
})
const card = await c1.next((e) => e.sessionId === session.id && e.type === 'approval_request', 'approval card')
check(/smoke-opencode-1/.test(JSON.stringify(card.detail)), 'O3 OpenCode asks before the command under ask, and the card names it', JSON.stringify(card.detail).slice(0, 80))
await c1.call('agents.respondApproval', { sessionId: session.id, requestId: card.requestId, decision: 'allow' })
await c1.next((e) => e.sessionId === session.id && e.type === 'turn_complete', 'turn end')
const result = c1.events.find((e) => e.sessionId === session.id && e.type === 'tool_result' && /smoke-opencode-1/.test(e.output ?? e.summary ?? ''))
check(!!result && result.ok, 'O3 the command ran and its output reads back ok', result ? `ok=${result.ok}` : 'no result with its output')
check(c1.events.some((e) => e.sessionId === session.id && e.type === 'context_update'), 'O3 the context share is read (usage_update)')
check(acpPidsOf(c1.host.pid).length === 1, 'O3 one agent process for the session')

c1.host.kill('SIGTERM')
await hostExit(c1.host)
check(acpPidsOf(c1.host.pid).length === 0, 'O4 a host that stops ends its agent process')

const c2 = await open()
await c2.call('agents.resumeSession', { sessionId: session.id }).catch(() => null)
await c2.call('agents.send', { sessionId: session.id, text: 'What was the code word? Reply with that word only.' })
await c2.next((e) => e.sessionId === session.id && e.type === 'turn_complete', 'resumed turn end')
check(/heron/i.test(textOf(c2.events, session.id)), 'O4 the reopened conversation remembers it', textOf(c2.events, session.id).slice(0, 80))

acpPidsOf(c2.host.pid)
c2.host.kill('SIGKILL')
await hostExit(c2.host)
const left = []
for (let i = 0; i < 20 && (left.length = 0, left.push(...acpPidsOf(c2.host.pid)), left.length); i++) await new Promise((r) => setTimeout(r, 500))
check(left.length === 0, 'O5 killing the host leaves no agent process of this run behind', left.join(',') || 'none')
for (const pid of left) {
  try {
    process.kill(Number(pid))
  } catch {}
}

log(failures === 0 ? 'all passed' : `${failures} failed`, `(data folder ${DATA})`)
process.exit(failures === 0 ? 0 : 1)
