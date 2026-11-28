// How Codex keys a conversation by folder. Usage: node codex-measure.mjs [codex-command]
// Makes its own scratch root (CODEX_HOME and two project folders) and prints what it finds; touches nothing else
// except reading ~/.codex/auth.json when COPY_AUTH=1 (a model turn needs a signed-in Codex).
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, renameSync, copyFileSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'

const codex = process.argv[2] ?? 'codex'
const root = mkdtempSync(join(tmpdir(), 'codex-folder-'))
const home = join(root, 'home'), oldDir = join(root, 'proj-old'), newDir = join(root, 'proj-new')
mkdirSync(home); mkdirSync(oldDir)
writeFileSync(join(oldDir, 'marker.txt'), 'x')
if (process.env.COPY_AUTH === '1') copyFileSync(join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'auth.json'), join(home, 'auth.json'))
console.log('root', root)

function server() {
  const child = spawn(codex, ['app-server'], { env: { ...process.env, CODEX_HOME: home }, cwd: root, shell: process.platform === 'win32', stdio: ['pipe', 'pipe', 'inherit'] })
  let buf = '', id = 0
  const wait = new Map(), listeners = []
  child.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1)
      let m; try { m = JSON.parse(line) } catch { continue }
      if (m.id !== undefined && m.method === undefined && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id) }
      else if (m.id !== undefined && m.method) child.stdin.write(JSON.stringify({ id: m.id, result: { decision: 'decline' } }) + '\n')
      else if (m.method) for (const l of listeners) l(m)
    }
  })
  const req = (method, params, ms = 60000) => new Promise((res) => { const n = ++id; wait.set(n, res); child.stdin.write(JSON.stringify({ id: n, method, params }) + '\n'); setTimeout(() => res({ timeout: ms }), ms) })
  const turn = (threadId, text) => new Promise(async (res) => {
    const seen = []
    const l = (m) => {
      if (m.method === 'item/completed' && m.params?.item?.type === 'commandExecution') seen.push({ command: m.params.item.command, cwd: m.params.item.cwd, output: String(m.params.item.aggregatedOutput ?? '').trim() })
      if (m.method === 'turn/completed') { listeners.splice(listeners.indexOf(l), 1); res({ status: m.params?.turn?.status, error: m.params?.turn?.error ?? null, commands: seen }) }
    }
    listeners.push(l)
    const r = await req('turn/start', { threadId, input: [{ type: 'text', text }] })
    if (r.error) { listeners.splice(listeners.indexOf(l), 1); res({ startError: r.error }) }
    setTimeout(() => res({ timeout: true, commands: seen }), 180000)
  })
  return { req, turn, stop: () => child.kill() }
}
const slash = (x) => x.split(String.fromCharCode(92)).join('/')
const naming = (dir) => files(home).filter((f) => { try { const t = readFileSync(join(home, f)); return t.includes(dir) || t.includes(slash(dir)) || t.includes(JSON.stringify(dir).slice(1, -1)) } catch { return false } })
const show = (label, v) => console.log(`== ${label}\n${JSON.stringify(v, null, 1).slice(0, 2000)}`)
const ask = 'Run exactly one shell command: pwd. Then reply with the path it printed.'

// 1. A conversation in the old folder
let s = server()
show('initialize', (await s.req('initialize', { clientInfo: { name: 'folder-measure', version: '0' } })).result ?? 'error')
const started = await s.req('thread/start', { cwd: oldDir, approvalPolicy: 'never', sandbox: 'read-only' })
const threadId = started.result?.thread?.id
show('thread/start', { threadId, cwd: started.result?.cwd, error: started.error })
show('turn in old folder', await s.turn(threadId, ask))
show('thread/list (no filter)', (await s.req('thread/list', { limit: 20 })).result?.data?.map((t) => ({ id: t.id, cwd: t.cwd, path: t.path })) ?? 'error')
s.stop()

// 2. The folder moves
renameSync(oldDir, newDir)
const files = (d) => readdirSync(d, { recursive: true }).filter((f) => statSync(join(d, f)).isFile())
show('CODEX_HOME files after the first turn', files(home))
show('files naming the old folder', naming(oldDir))

// 3. From the new folder: lookups and turns
s = server()
await s.req('initialize', { clientInfo: { name: 'folder-measure', version: '0' } })
for (const p of [{ limit: 20 }, { limit: 20, cwd: newDir }, { limit: 20, cwd: oldDir }]) {
  const r = await s.req('thread/list', p)
  show(`thread/list ${JSON.stringify(p)}`, r.error ?? r.result?.data?.map((t) => ({ id: t.id, cwd: t.cwd })))
}
const r1 = await s.req('thread/resume', { threadId, approvalPolicy: 'never', sandbox: 'read-only', excludeTurns: true })
show('thread/resume without cwd (what Centralu sends)', r1.error ?? { cwd: r1.result?.cwd, threadCwd: r1.result?.thread?.cwd })
if (!r1.error) show('turn after resume without cwd', await s.turn(threadId, ask))
s.stop()
s = server()
await s.req('initialize', { clientInfo: { name: 'folder-measure', version: '0' } })
const r2 = await s.req('thread/resume', { threadId, cwd: newDir, approvalPolicy: 'never', sandbox: 'read-only', excludeTurns: true })
show('thread/resume with cwd = new folder', r2.error ?? { cwd: r2.result?.cwd, threadCwd: r2.result?.thread?.cwd })
if (!r2.error) show('turn after resume with cwd', await s.turn(threadId, ask))
show('thread/list after both', (await s.req('thread/list', { limit: 20, cwd: newDir })).result?.data?.map((t) => ({ id: t.id, cwd: t.cwd })) ?? 'error')
s.stop()
show('files naming the old folder at the end', naming(oldDir))
show('files naming the new folder at the end', naming(newDir))
process.exit(0)
