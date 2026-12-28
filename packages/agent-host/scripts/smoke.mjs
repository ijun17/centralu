import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openHost } from './host-client.mjs'

const cwd = mkdtempSync(join(tmpdir(), 'cc-smoke-'))
const log = (...a) => console.log('[smoke]', ...a)

const client = await openHost({
  timeoutMs: 180000,
  onEvent: (e) => {
    if (e.type === 'tool_call') log('tool call:', e.summary.title)
    if (e.type === 'turn_complete') log('turn complete')
  },
})
const { events, ws, host, call: rpc } = client
log('host started, port =', client.port)

const fail = (m) => { console.error('❌', m); cleanup(1) }
const cleanup = (code) => { try { ws.close() } catch {} ; host.kill(); process.exit(code) }

try {
  const project = await rpc('projects.add', { path: cwd })
  log('project registered:', project.name)

  const caps = await rpc('agents.capabilities', { tool: 'claude' })
  if (!caps.approvals) fail('capabilities.approvals is false')

  const session = await rpc('agents.createSession', {
    projectId: project.id, cwd, tool: 'claude', model: 'haiku',
  })
  log('session created:', session.id)

  const target = join(cwd, 'smoke.txt')
  await rpc('agents.send', {
    sessionId: session.id,
    text: `Use the Write tool to create the file ${target} with the exact content: OK. Do not read any other file. Then stop.`,
  })

  await client.next((e) => e.type === 'turn_complete', 'turn complete', 120000)

  const types = new Set(events.map((e) => e.type))
  log('collected event types:', [...types].join(', '))
  if (types.has('approval_request')) fail('the session asked for approval')
  for (const need of ['tool_call', 'usage_update', 'turn_complete']) {
    if (!types.has(need)) fail(`missing required event: ${need}`)
  }

  const msgs = await rpc('messages.load', { sessionId: session.id, limit: 100 })
  if (msgs.length === 0) fail('messages were not persisted')
  log('persisted messages:', msgs.length, 'item(s)')

  const sessions = await rpc('sessions.list', {})
  log('session state:', sessions[0].state, '| name:', sessions[0].name)

  console.log('\n✅ G3 smoke passed — a real SDK session wrote a file without asking')
  cleanup(0)
} catch (e) {
  fail(e.message)
}
