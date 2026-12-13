import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ClaudeAdapter } from '../src/adapters/claude/index.js'
import { CodexAdapter } from '../src/adapters/codex/index.js'
import { runGit } from '../src/dev-services/git-exec.js'
import type { NormalizedEvent } from '@cc/protocol'

const cwd = mkdtempSync(join(tmpdir(), 'switch-probe-'))
console.log('cwd:', cwd)

const log = (tag: string) => (e: NormalizedEvent) => {
  if (e.type === 'message_delta') return
  console.log(`  [${tag}] ${e.type}${'reason' in e && e.reason ? ` (${e.reason})` : ''}`)
  if (e.type === 'error') console.log('      →', JSON.stringify(e).slice(0, 300))
}

async function answers(h: { send: (t: string) => void }, tag: string, sink: NormalizedEvent[]) {
  h.send('Reply with exactly: OK')
  const start = Date.now()
  while (Date.now() - start < 60_000) {
    if (sink.some((e) => e.type === 'turn_complete')) return true
    if (sink.some((e) => e.type === 'error')) return false
    await new Promise((r) => setTimeout(r, 300))
  }
  console.log(`  [${tag}] no outcome within 60 seconds`)
  return false
}

const claude = new ClaudeAdapter({ userSettings: false })
const aEvents: NormalizedEvent[] = []
const a = await claude.createSession(
  { sessionId: 'probe', cwd, model: 'sonnet', permissionPreset: 'auto' },
  (e) => { aEvents.push(e); log('claude')(e) },
)
console.log('claude first turn:', (await answers(a, 'claude', aEvents)) ? 'answered' : 'failed')
const externalId = a.externalId
console.log('claude externalId:', externalId)
await a.dispose()

console.log('\n── [reproducing pre-fix] switching to codex while carrying model="sonnet" ──')
const codex = new CodexAdapter({ git: runGit })
const bEvents: NormalizedEvent[] = []
try {
  const b = await codex.createSession(
    { sessionId: 'probe', cwd, model: 'sonnet', permissionPreset: 'auto' },
    (e) => { bEvents.push(e); log('codex')(e) },
  )
  console.log('codex session created: success')
  console.log('codex first turn:', (await answers(b, 'codex', bEvents)) ? 'answered' : 'failed')
  await b.dispose()
} catch (e) {
  console.log('codex session created: failed —', (e as Error).message)
}

console.log('\n── [after the fix] to codex, dropping the model ──')
const cEvents: NormalizedEvent[] = []
try {
  const c = await codex.createSession(
    { sessionId: 'probe2', cwd, permissionPreset: 'auto' },
    (e) => { cEvents.push(e); log('codex-plain')(e) },
  )
  console.log('codex (no model) first turn:', (await answers(c, 'codex-plain', cEvents)) ? 'answered' : 'failed')
  await c.dispose()
} catch (e) {
  console.log('codex (no model) creation failed —', (e as Error).message)
}

process.exit(0)
