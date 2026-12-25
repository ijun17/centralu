import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureToolPath } from '../src/env-path.js'
import type { NormalizedEvent } from '@cc/protocol'

await ensureToolPath()
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const only = process.argv[2]

async function waitFor(events: NormalizedEvent[], pred: (e: NormalizedEvent) => boolean, ms: number) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const hit = events.find(pred)
    if (hit) return hit
    await wait(300)
  }
  return null
}

async function codexSmoke() {
  const { CodexAdapter } = await import('../src/adapters/codex/index.js')
  const { runGit } = await import('../src/dev-services/git-exec.js')
  const cwd = mkdtempSync(join(tmpdir(), 'cc-goal-x-'))
  const events: NormalizedEvent[] = []
  const adapter = new CodexAdapter({ git: runGit })
  const h = await adapter.createSession({ sessionId: 'goal-x', cwd, permissionPreset: 'auto' }, (e) => {
    events.push(e)
    if (e.type === 'goal') console.log('[codex] goal event:', JSON.stringify(e.goal))
    if (e.type === 'message_delta') console.log('[codex] chat line:', e.text)
    if (e.type === 'error') console.log('[codex] error:', e.error.message)
  })

  h.send('/goal keep the build green')
  const set = await waitFor(events, (e) => e.type === 'goal' && e.goal !== null, 15_000)
  console.log('[codex] goal event after set:', set ? 'O' : 'X (did not arrive)')

  h.send('/goal')
  await waitFor(events, (e) => e.type === 'message_delta' && /Goal|goal/.test(e.text ?? ''), 10_000)

  const before = events.length
  h.send('/goal clear')
  const cleared = await waitFor(
    events,
    (e, i = events.indexOf(e)) => i >= before && e.type === 'goal' && e.goal === null,
    15_000,
  )
  console.log('[codex] goal:null event after clear:', cleared ? 'O' : 'X (did not arrive)')

  await h.dispose().catch(() => {})
  rmSync(cwd, { recursive: true, force: true })
  return { set: !!set, cleared: !!cleared }
}

async function claudeSmoke() {
  const { ClaudeAdapter } = await import('../src/adapters/claude/index.js')
  const cwd = mkdtempSync(join(tmpdir(), 'cc-goal-c-'))
  const events: NormalizedEvent[] = []
  const adapter = new ClaudeAdapter({ userSettings: false })
  const h = await adapter.createSession(
    { sessionId: 'goal-c', cwd, permissionPreset: 'auto', model: 'haiku' },
    (e) => {
      events.push(e)
      if (e.type === 'goal') console.log('[claude] goal event:', JSON.stringify(e.goal))
      if (e.type === 'message_delta') console.log('[claude] chat line:', (e.text ?? '').slice(0, 120))
    },
  )

  h.send('/goal a file named done.txt exists in this directory')
  const notice = await waitFor(
    events,
    (e) => e.type === 'message_delta' && /interactive Claude CLI/.test(e.text ?? ''),
    5_000,
  )
  console.log('[claude] one honest refusal line:', notice ? 'O' : 'X (did not arrive)')

  await h.dispose().catch(() => {})
  rmSync(cwd, { recursive: true, force: true })
  return { any: !!notice }
}

console.log('=== goal smoke ===')
if (only !== 'claude') {
  const x = await codexSmoke()
  console.log(`[codex] verdict: set=${x.set ? 'O' : 'X'} clear=${x.cleared ? 'O' : 'X'}`)
}
if (only !== 'codex') {
  const c = await claudeSmoke()
  console.log(`[claude] verdict: /goal honest refusal=${c.any ? 'O' : 'X'} (SDK has no goal API — measured)`)
}
process.exit(0)
