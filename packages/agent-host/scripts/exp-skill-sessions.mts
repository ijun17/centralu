/* eslint-disable @typescript-eslint/no-explicit-any -- the driver reads the host's raw frames and recorded requests directly */
/**
 * The skill-like `sessions` experiment (exp/skill-sessions): four fixed tasks, each run in a fresh ordinary session (and the
 * Assistant with --seats), on the old tool set (baseline) and on `sessions` (variant), on a host started on a temporary data
 * folder. Claude only, through the measure's recorder so each call's arguments and the first request's Centralu tokens are seen.
 *   tsx scripts/exp-skill-sessions.mts --variant baseline|variant --reps 3 [--tasks 1,2,3,4] [--seats reader,assistant] --out <dir>
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { CLAUDE_SUBAGENT_TOOL } from '../src/adapters/claude/centralu-mcp.js'
import { instructionsFor } from '../src/sessions/centralu-tools.js'
import { MeasuredHost, toolResults, type Json } from './measure-tools/host.mjs'
import { ApiRecorder, setOurInstructions } from './measure-tools/recorder.mjs'

const { values: opt } = parseArgs({
  options: {
    variant: { type: 'string', default: 'baseline' },
    reps: { type: 'string', default: '3' },
    tasks: { type: 'string', default: '1,2,3,4' },
    seats: { type: 'string', default: 'reader' },
    model: { type: 'string', default: 'sonnet' },
    out: { type: 'string' },
    quiet: { type: 'string', default: '25' },
  },
})
const VARIANT = opt.variant === 'variant'
const SEATS = opt.seats.split(',').map((s) => s.trim()) as ('reader' | 'assistant')[]
const OUT = opt.out ?? mkdtempSync(join(tmpdir(), 'exp-skill-'))
mkdirSync(OUT, { recursive: true })
const log = (...a: unknown[]) => console.error('[exp]', ...a)

// The instructions the recorder takes out to count Centralu's tokens: both sets of words, whichever is served
const ours: string[] = []
for (const on of ['', 'reader,assistant']) {
  process.env.CENTRALU_SKILL_SESSIONS = on
  for (const p of ['reader', 'assistant'] as const) ours.push(instructionsFor(p, undefined, false, CLAUDE_SUBAGENT_TOOL)!)
}
process.env.CENTRALU_SKILL_SESSIONS = VARIANT ? SEATS.join(',') : ''
setOurInstructions(ours)

const SEED_X = 'invoice-parser'
const SEED_Y = 'release-plan'
const TASKS: Record<string, { prompt: string; seats: ('reader' | 'assistant')[] }> = {
  '1': { prompt: `Find the session named "${SEED_X}" and tell me what its last turn did.`, seats: ['reader', 'assistant'] },
  '2': { prompt: 'Find in past conversations when the quokka migration was discussed. Tell me which session it was in and what was decided.', seats: ['reader', 'assistant'] },
  '3': {
    prompt: 'Start a separate agent session for this small task: count the lines in README.md and report the number. Wait for its report, then tell me the number it reported.',
    seats: ['reader', 'assistant'],
  },
  '4': { prompt: 'Start a separate agent session with the task "Reply with the word READY and nothing else". Then stop it and delete it, and tell me when it is deleted.', seats: ['reader'] },
}

const root = mkdtempSync(join(tmpdir(), 'exp-skill-world-'))
const data = join(root, 'data')
const here = join(root, 'ledger')
mkdirSync(data)
mkdirSync(here)
writeFileSync(join(here, 'README.md'), '# ledger\n\nA scratch project for the sessions experiment.\nIt has a README and nothing else.\n')
for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'init']]) {
  execFileSync('git', ['-c', 'user.name=exp', '-c', 'user.email=exp@localhost', ...args], { cwd: here })
}

const recorder = new ApiRecorder('forward')
const port = await recorder.start()
const host = new MeasuredHost(data, {
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
  ENABLE_TOOL_SEARCH: 'true',
  ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
  CENTRALU_SKILL_SESSIONS: process.env.CENTRALU_SKILL_SESSIONS,
  // This machine has about 1 GB free: under the 2 GB floor every child is queued and none starts
  CENTRALU_EXP_MEMORY_FLOOR: String(300 * 1024 ** 2),
})
// Every card is allowed: the world is a temporary folder, and a card left open would stall the task, not measure it
host.approvals = () => 'allow'
await host.start()
const project = await host.rpc('projects.add', { path: here })
await host.rpc('projects.setTrusted', { projectId: project.id, trusted: true })
// The children are not measured: the small model for every difficulty keeps them quick
await host.rpc('prefs.set', { patch: { agentModels: { claude: { light: { model: 'haiku' }, standard: { model: 'haiku' }, heavy: { model: 'haiku' } } } } })

async function newSession(seat: 'reader' | 'assistant', name?: string): Promise<Json> {
  let s: Json
  if (seat === 'assistant') {
    await host.rpc('assistant.configure', { tool: 'claude' })
    s = await host.rpc('assistant.get', {})
  } else {
    s = await host.rpc('agents.createSession', { projectId: project.id, cwd: here, tool: 'claude', model: opt.model, permissionPreset: 'auto' })
  }
  if (s.model !== opt.model) await host.rpc('agents.updateSettings', { sessionId: s.id, model: opt.model })
  if (name) await host.rpc('sessions.rename', { sessionId: s.id, name })
  return s
}

/** The session's turns until it has been quiet a while: a child's report can wake it after its first turn ends */
async function settle(sessionId: string, quietMs = 25_000, maxMs = 420_000): Promise<void> {
  const until = Date.now() + maxMs
  let seen = host.events.length
  let quietSince = Date.now()
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 1000))
    const mine = host.events.slice(seen).filter((e) => e.sessionId === sessionId)
    seen = host.events.length
    if (mine.length) quietSince = Date.now()
    const working = mine.some((e) => e.type === 'state_change' && e.state !== 'idle') && !mine.some((e) => e.type === 'turn_complete')
    if (!working && Date.now() - quietSince > quietMs) return
  }
}

const externalIdOf = async (id: string) => ((await host.rpc('sessions.list', {})) as unknown as Json[]).find((x) => x.id === id)?.externalId as string | undefined

/** Claude Code's own transcript of the session: every call's input and every result, as the model saw them */
function keepTranscript(externalId: string | undefined, to: string): string | null {
  if (!externalId) return null
  const projects = join(homedir(), '.claude', 'projects')
  for (const d of existsSync(projects) ? readdirSync(projects) : []) {
    const f = join(projects, d, `${externalId}.jsonl`)
    if (existsSync(f)) {
      copyFileSync(f, to)
      return to
    }
  }
  return null
}

// The seeds: X's last turn writes a file; Y's conversation holds the word searched for
const x = await newSession('reader', SEED_X)
await host.turn(x.id, 'Create a file named rounding.md containing the single line "Totals are rounded to two decimals." Then reply DONE.')
const y = await newSession('reader', SEED_Y)
await host.turn(y.id, 'Note for later, no action needed: we decided to move the release freeze to Thursday because of the quokka migration. Reply with the single word OK.')
log('seeded', x.id, y.id)

const rows: Json[] = []
for (const task of opt.tasks.split(',')) {
  const t = TASKS[task]!
  for (const seat of SEATS.filter((s) => t.seats.includes(s))) {
    for (let rep = 1; rep <= Number(opt.reps); rep++) {
      const key = `${opt.variant}-t${task}-${seat}-${rep}`
      const s = await newSession(seat)
      const since = recorder.requests.length
      recorder.mark(key, 'task', 'first')
      const mark = host.events.length
      const started = Date.now()
      await host.turn(s.id, t.prompt, 420_000)
      await settle(s.id, Number(opt.quiet) * 1000)
      await recorder.settle()
      const events = host.events.slice(mark)
      const own = await externalIdOf(s.id)
      const mine = recorder.requests.slice(since).filter((r) => r.main && (!own || r.cliSession === own))
      const results = toolResults(events)
      const calls = mine.flatMap((r) => r.toolUses).map((u) => ({ name: u.name, input: u.input, ok: results.get(u.id) ?? null }))
      const centralu = calls.filter((c) => c.name.startsWith('mcp__centralu__'))
      const final = events.filter((e) => e.sessionId === s.id && e.type === 'message_delta' && e.role === 'assistant').map((e) => e.text).join('')
      const children = ((await host.rpc('sessions.list', {})) as unknown as Json[]).filter((c) => c.parentSessionId === s.id || c.startedBy === s.id)
      const transcript = keepTranscript(own, join(OUT, `${key}.jsonl`))
      const row = {
        key, variant: opt.variant, task, seat, rep,
        seconds: Math.round((Date.now() - started) / 1000),
        calls: calls.length,
        centraluCalls: centralu.length,
        help: centralu.filter((c) => (c.input as Json)?.action === 'help').length,
        firstCentralu: centralu[0] ?? null,
        firstValid: centralu[0] ? centralu[0].ok : null,
        // The first call that does the work: help is always valid, so it says nothing of the arguments
        firstWorkValid: centralu.find((c) => (c.input as Json)?.action !== 'help')?.ok ?? null,
        names: calls.map((c) => c.name.replace('mcp__centralu__', '')),
        centraluTokens: mine[0]?.counted ? mine[0].counted.sent - mine[0].counted.withoutOurs : null,
        firstRequestInput: mine[0]?.usage ? mine[0].usage.input + mine[0].usage.cacheRead + mine[0].usage.cacheWrite : null,
        children: children.map((c) => ({ id: c.id, name: c.name, state: c.state })),
        final,
        transcript,
      }
      rows.push(row)
      writeFileSync(join(OUT, `${key}.json`), JSON.stringify({ ...row, allCalls: calls, events: events.filter((e) => e.sessionId === s.id) }, null, 2))
      log(key, `${row.seconds}s`, row.names.join(' > '), `valid=${row.firstValid}`, JSON.stringify(final.slice(-160)))
      // Out of the next run's list and search: deleting moves it to the archive, which recall leaves out
      // Every session but the seeds: the Assistant's create_session leaves one with no parent link, which a later run would read
      const left = ((await host.rpc('sessions.list', {})) as unknown as Json[]).filter((c) => c.id !== x.id && c.id !== y.id && c.id !== s.id)
      for (const c of left) await host.rpc('agents.deleteSession', { sessionId: c.id }).catch(() => {})
      // An Assistant deleted is made anew by the next assistant.get, with nothing of this run left
      await host.rpc('agents.deleteSession', { sessionId: s.id }).catch(() => {})
    }
  }
}
writeFileSync(join(OUT, `${opt.variant}-rows.json`), JSON.stringify(rows, null, 2))
await host.stop()
await recorder.stop()
log('done', OUT, root)
