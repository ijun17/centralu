/**
 * What Centralu's MCP tools cost a session (#513): resident tokens per session kind, cache reads and
 * writes per request and which event caused a rebuild, tool selection, first-try argument validity,
 * and how much tool results add over a longer session. One repeatable run, so a change to how tools
 * are exposed (#419, #512) is decided on a before and an after. How to run it and read it, and the
 * baseline: docs/tool-cost.md.
 *
 *   pnpm measure:tools                      dry: no model calls (definitions, and the real Claude CLI's
 *                                           requests against a fake API: the prefix through app calls,
 *                                           a restart and a wake)
 *   pnpm measure:tools --live               live: real models, small by default (haiku; Codex's smallest)
 *   pnpm measure:tools --compare a.json b.json
 *
 * Options: --cli claude,codex  --reps 2  --model haiku  --codex-model <id>  --change-model <id|none>
 *          --phases resident,cache,results,selection  --prompts <file>  --out <file>  --keep
 *          --kinds none,session,assistant,builder (the session kinds the resident phase starts)
 *          --only <id,id> (run only these prompts of the set)
 *
 * Every host it starts runs on a temporary data folder (`CC_DATA_DIR` and `--db`), never `~/.centralu`.
 * Live runs use the person's own CLI logins, as the earlier probes did.
 *
 * The script measures the checkout it runs from (it imports the host's source): a before and an after are two runs,
 * one in each checkout (`pnpm worktree add`), and `--compare` reads both files, an older build's included.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import type { z } from 'zod'
import { execTool } from '../src/tool-run.js'
import { COMMAND_ARGS } from '../src/sessions/centralu-command-defs.js'
import { COMMAND_NAMES } from '../src/sessions/centralu-commands.js'
import { TOOL_ROLES, residentCost, type ResidentCost } from '../src/sessions/tool-cost.js'
import { argsObject } from '../src/tools/action-tool.js'
import { APP_TOOL } from '../src/tools/app-tool.js'
import { MAIL_TOOL } from '../src/tools/mail-tool.js'
import { shownActions, TOOL_NAMES, type RoleName } from '../src/tools/roles.js'
import { SESSIONS_TOOL } from '../src/tools/sessions-tool.js'
import { ASSISTANT_PROMPT, SHARED_PROMPT } from '../src/tools/system-prompt.js'
import { MeasuredHost, bareName, toolCalls, toolResults, type Call, type Json } from './measure-tools/host.mjs'
import { ApiRecorder, call, say, setOurPrompt, type RecordedRequest, type Usage } from './measure-tools/recorder.mjs'
import { REBUILD_TOKENS, compare, median, printSummary, total, withLoss, type Cli, type RequestRow, type SelectionRun, type Summary } from './measure-tools/report.mjs'

const { values: opt, positionals } = parseArgs({
  options: {
    live: { type: 'boolean', default: false },
    compare: { type: 'boolean', default: false },
    cli: { type: 'string', default: 'claude,codex' },
    reps: { type: 'string', default: '2' },
    model: { type: 'string', default: 'haiku' },
    'codex-model': { type: 'string' },
    'change-model': { type: 'string' },
    phases: { type: 'string' },
    prompts: { type: 'string' },
    out: { type: 'string' },
    keep: { type: 'boolean', default: false },
    only: { type: 'string' },
    kinds: { type: 'string', default: 'none,session,assistant,builder' },
  },
  allowPositionals: true,
})

if (opt.compare) {
  const [a, b] = positionals
  if (!a || !b) throw new Error('--compare takes two JSON files: before and after')
  const read = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as { summary: Summary; meta: Json }
  const before = read(a)
  const after = read(b)
  console.log(`before: ${a} (${before.meta.mode}, ${before.meta.commit}, ${JSON.stringify(before.meta.versions)})`)
  console.log(`after:  ${b} (${after.meta.mode}, ${after.meta.commit}, ${JSON.stringify(after.meta.versions)})`)
  compare(before.summary, after.summary)
  process.exit(0)
}

const LIVE = opt.live
const REPS = Math.max(1, Number(opt.reps))
const CLIS = opt.cli.split(',').map((s) => s.trim()) as Cli[]
const PHASES = new Set((opt.phases ?? (LIVE ? 'resident,cache,results,selection' : 'resident,cache,results')).split(','))
const PROMPTS_FILE = opt.prompts ?? fileURLToPath(new URL('./measure-tools/prompts.json', import.meta.url))
const PROMPTS = JSON.parse(readFileSync(PROMPTS_FILE, 'utf8')) as {
  seed: string
  /**
   * The permission preset of every selection session, when not the default `normal`. #512's prompts ask for
   * things to be done, and under `normal` the person's own bypass applies, so `safe` keeps the agent's own
   * tools (and the person's skills) to a declined card while Centralu's run under every preset
   */
  preset?: 'safe' | 'normal' | 'auto'
  /**
   * role: the seat the prompt is put to (`session`: an ordinary session of the project). expect: the calls that answer it, as
   * `<tool>.<action>` (`sessions.read`, `centralu.<command>`). fresh: the Assistant's prompt runs in a new Assistant every
   * repetition, with nothing it made before left over
   */
  selection: { id: string; role: RoleName; prompt: string; expect: string[]; fresh?: boolean }[]
}

type ActionSchemas = Record<string, z.ZodObject<z.ZodRawShape>>

/** Every `<tool>.<action>` a role can call, with the schema its arguments are checked against */
function callsOf(role: RoleName): ActionSchemas {
  const out: ActionSchemas = {}
  for (const [name, spec] of [['mail', MAIL_TOOL], ['sessions', SESSIONS_TOOL], ['app', APP_TOOL]] as const) {
    for (const a of shownActions(role, name, spec.actions)) out[`${name}.${a.name}`] = a.args
  }
  if (role === 'assistant') for (const c of COMMAND_NAMES) out[`centralu.${c}`] = COMMAND_ARGS[c]
  return out
}
const CALLS = { assistant: callsOf('assistant'), session: callsOf('session') } satisfies Record<RoleName, ActionSchemas>

// A prompt set written for another build's tools would count every run as wrong: it is refused before anything starts
for (const p of PROMPTS.selection) {
  if (!TOOL_ROLES.includes(p.role)) throw new Error(`${PROMPTS_FILE}: prompt ${p.id} has role ${JSON.stringify(p.role)}; the roles are ${TOOL_ROLES.join(', ')}`)
  const unknown = p.expect.filter((e) => !CALLS[p.role][e])
  if (unknown.length) throw new Error(`${PROMPTS_FILE}: prompt ${p.id} expects ${unknown.join(', ')}, which the ${p.role} role cannot call (written as <tool>.<action>)`)
}
// What the recorder takes out of a request to count Centralu's own tokens: the system prompt's Centralu lines
setOurPrompt([SHARED_PROMPT, ASSISTANT_PROMPT])
if (opt.only) {
  const only = opt.only.split(',').map((x) => x.trim())
  PROMPTS.selection = PROMPTS.selection.filter((p) => only.includes(p.id))
}
const KINDS = opt.kinds.split(',').map((s) => s.trim())
const FIXTURE = fileURLToPath(new URL('../src/apps/external/test-fixtures/app.mjs', import.meta.url))
const OK = 'Reply with the single word OK.'
const log = (...a: unknown[]) => console.error('[measure]', ...a)

/** A CLI's `--version` (`execTool`); null when it does not answer */
async function version(cmd: string): Promise<string | null> {
  return execTool(cmd, ['--version'], { timeoutMs: 30_000 }).then((r) => r.stdout.trim(), () => null)
}

const versions = { claude: await version('claude'), codex: await version('codex'), node: process.version }
const commit = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
})()

// Both CLIs are served the same definitions (tools/runner.ts); each keeps its column, so an older build's file still compares
const definitions = Object.fromEntries((['claude', 'codex'] as const).map((cli) => [cli, Object.fromEntries(TOOL_ROLES.map((r) => [r, residentCost(r)]))])) as Record<
  Cli,
  Record<string, ResidentCost>
>
const summary: Summary = { definitions }
const raw: { claudeRequests: RecordedRequest[]; approvals: unknown[]; models: Json } = { claudeRequests: [], approvals: [], models: {} }

/** The scratch world of one host: two trusted git projects, the second sharing a counter app */
async function world(cli: Cli, recorder: ApiRecorder | null) {
  const root = mkdtempSync(join(tmpdir(), `cc-measure-tools-${cli}-`))
  const data = join(root, 'data')
  mkdirSync(data)
  const here = join(root, 'website')
  const there = join(root, 'ops')
  for (const d of [here, there]) {
    mkdirSync(d)
    writeFileSync(join(d, 'README.md'), `# ${basename(d)}\n\nA scratch project for the tool measurement.\n`)
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: d })
    execFileSync('git', ['-c', 'user.name=measure', '-c', 'user.email=measure@localhost', 'add', '.'], { cwd: d })
    execFileSync('git', ['-c', 'user.name=measure', '-c', 'user.email=measure@localhost', 'commit', '-q', '-m', 'init'], { cwd: d })
  }
  const appDir = join(there, '.centralu', 'apps', 'counter')
  mkdirSync(appDir, { recursive: true })
  writeFileSync(
    join(appDir, 'centralu.app.json'),
    JSON.stringify({
      manifestVersion: 1,
      id: 'counter',
      name: 'Counter',
      version: '0.1.0',
      description: 'Keeps one shared number for the team: peek reads it, poke sets it.',
      server: { command: process.execPath, args: [FIXTURE, '--mode', 'attach'] },
    }),
  )
  const env: Record<string, string> = {}
  if (recorder) {
    env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${recorder.port}`
    /*
     * Claude Code turns tool search off when the API is not first-party, which a local base URL is
     * (measured, CLI 2.1.289: every MCP tool loaded, no ToolSearch). On is its default against the real API.
     */
    env.ENABLE_TOOL_SEARCH = 'true'
  }
  // The account's claude.ai connectors come up at different moments run to run and moved the baseline (#320's probe)
  env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
  /*
   * Claude Code's auto memory off (#512): asked to keep a procedure, a trial's assistant wrote it to
   * ~/.claude/projects/<the scratch folder>/memory, and every later assistant of the run starts in the same
   * folder and would read it, so one repetition answered the next
   */
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1'
  // Dry: no credential leaves for the fake API, and none is needed
  if (recorder && !LIVE) env.ANTHROPIC_API_KEY = 'sk-ant-measure-dry-run'
  const host = new MeasuredHost(data, env)
  await host.start()
  const pHere = await host.rpc('projects.add', { path: here })
  const pThere = await host.rpc('projects.add', { path: there })
  for (const p of [pHere, pThere]) await host.rpc('projects.setTrusted', { projectId: p.id, trusted: true })
  await host.rpc('apps.setShared', { appId: 'counter', projectId: pThere.id, shared: true })
  return { root, here, there, host, pHere, pThere }
}

type World = Awaited<ReturnType<typeof world>>

/** The model a measured session runs on */
async function modelsFor(cli: Cli, host: MeasuredHost): Promise<{ model: string | undefined; change: string | undefined }> {
  if (cli === 'claude') return { model: opt.model, change: opt['change-model'] === 'none' ? undefined : (opt['change-model'] ?? 'sonnet') }
  const list = ((await host.rpc('agents.models', { tool: 'codex' }).catch(() => ({ models: [] }))).models ?? []) as { id: string }[]
  log(`codex models: ${list.map((m) => m.id).join(', ') || '(none listed)'}`)
  // The account's default unless told otherwise: Codex's model names do not say which is small
  const model = opt['codex-model']
  const change = opt['change-model'] === 'none' ? undefined : (opt['change-model'] ?? list.find((m) => m.id !== (model ?? list[0]?.id))?.id)
  return { model, change }
}

/** One measured CLI: its host, its recorder (Claude), and the per-request rows of what it drives */
class Driver {
  private lastCodex = new Map<string, Usage>()
  model: string | undefined
  changeModel: string | undefined

  constructor(
    readonly cli: Cli,
    readonly w: World,
    readonly recorder: ApiRecorder | null,
  ) {}

  get host() {
    return this.w.host
  }

  async session(kind: 'none' | 'session' | 'assistant' | 'builder'): Promise<Json> {
    const { host, pHere, pThere, here } = this.w
    let s: Json
    if (kind === 'assistant') {
      await host.rpc('assistant.configure', { tool: this.cli })
      s = await host.rpc('assistant.get', {})
    } else if (kind === 'builder') {
      s = await host.rpc('apps.createBuilder', { appId: 'counter', projectId: pThere.id, tool: this.cli })
    } else {
      s = await host.rpc('agents.createSession', { projectId: pHere.id, cwd: here, tool: this.cli, ...(this.model ? { model: this.model } : {}), permissionPreset: 'normal' })
    }
    if (s.tool !== this.cli) s = await host.rpc('agents.switchTool', { sessionId: s.id, tool: this.cli })
    /*
     * A seat created by its own RPC takes no model, so it is set before the first turn. On Codex that once broke the
     * seat (#524: the restart resumed a thread with nothing written yet); the first baseline measured those seats on
     * their default model instead.
     */
    if (this.model && s.model !== this.model) await host.rpc('agents.updateSettings', { sessionId: s.id, model: this.model })
    return s
  }

  async remove(sessionId: string): Promise<boolean> {
    return this.host
      .rpc('agents.deleteSession', { sessionId })
      .then(() => true)
      .catch(() => false)
  }

  /** One turn, and its requests as rows: the recorder's for Claude, the usage the host reports for Codex */
  async turn(key: string, sessionId: string, step: string, event: string, text: string, opts: { fake?: Parameters<ApiRecorder['queue']> } = {}) {
    const since = this.recorder?.requests.length ?? 0
    this.recorder?.mark(key, step, event)
    if (this.recorder && !LIVE) this.recorder.queue(...(opts.fake ?? []))
    const events = await this.host.turn(sessionId, text)
    // Codex's last usage report can trail the turn's end
    if (this.cli === 'codex') await new Promise((r) => setTimeout(r, 3000))
    let rows: RequestRow[]
    let calls: Call[]
    if (this.recorder) {
      await this.recorder.settle()
      /*
       * The CLI's own errands (a title) are left out; a request that failed has no usage. So are other sessions':
       * every Claude session of the host goes through the recorder, and a turn can start one (#512: a builder the
       * Assistant handed work to made its requests inside the Assistant's window)
       */
      const window = this.recorder.requests.slice(since).filter((r) => r.main)
      const listed = ((await this.host.rpc('sessions.list', {}).catch(() => [])) as unknown as Json[]).find((x) => x.id === sessionId)
      const own = typeof listed?.externalId === 'string' ? listed.externalId : (window[0]?.cliSession ?? null)
      const mine = own && window.some((r) => r.cliSession === own) ? window.filter((r) => r.cliSession === own) : window
      rows = mine.map(rowOf)
      const results = toolResults(events)
      calls = mine.flatMap((r) => r.toolUses).map((t) => ({ name: t.name, args: t.input, callId: t.id, ok: results.get(t.id) ?? null }))
    } else {
      calls = toolCalls(events)
      rows = []
      let first = true
      for (const e of events.filter((x) => x.type === 'usage_update')) {
        const t = e.tokens as { inputTokens: number; cacheReadTokens: number; cacheCreationTokens: number; outputTokens: number }
        // Codex reports the thread's running totals: one request is the difference from the last report
        const now: Usage = { input: t.inputTokens, cacheRead: t.cacheReadTokens, cacheWrite: t.cacheCreationTokens, output: t.outputTokens }
        const prev = this.lastCodex.get(key)
        this.lastCodex.set(key, now)
        const d = prev ? { input: now.input - prev.input, cacheRead: now.cacheRead - prev.cacheRead, cacheWrite: now.cacheWrite - prev.cacheWrite, output: now.output - prev.output } : now
        const usage = Object.values(d).some((v) => v < 0) ? now : d
        // The same totals reported again (a resumed thread repeats its last report) are not a request
        if (prev && Object.values(d).every((v) => v === 0)) continue
        rows.push({ step, event: first ? event : 'same turn', usage, ...(first ? { toolCalls: calls.map((c) => bareName(c.name)) } : {}) })
        first = false
      }
    }
    return { events, rows, calls }
  }
}

function rowOf(r: RecordedRequest): RequestRow {
  return {
    step: r.step,
    event: r.event,
    usage: r.usage,
    tools: r.tools,
    deferredEntries: r.deferredEntries,
    deferredEntryNames: r.deferredEntryNames,
    system: r.system,
    history: r.history,
    loadedCentralu: r.centraluLoaded,
    appLoaded: r.appLoaded,
    deferred: r.deferredNames.filter((n) => n.startsWith('mcp__centralu__') || n.startsWith('mcp__app-')),
    resultChars: r.resultChars,
    toolCalls: r.toolUses.map((t) => t.name),
    chars: { tools: r.toolsChars, centralu: r.centraluChars, system: r.systemChars },
    ...(r.counted ? { counted: r.counted } : {}),
  }
}

/** Resident context: a fresh session of each kind, one short turn, its first request */
async function residentPhase(d: Driver): Promise<void> {
  const kinds = (['none', 'session', 'assistant', 'builder'] as const).filter((k) => KINDS.includes(k))
  const out: NonNullable<Summary['resident']>[Cli] = {}
  const walk: RequestRow[] = []
  for (const kind of kinds) {
    const runs: number[] = []
    const ours: number[] = []
    let chars: RequestRow['chars']
    for (let rep = 0; rep < REPS; rep++) {
      if (kind === 'none') await d.host.rpc('prefs.set', { patch: { sessionTools: false } })
      const s = await d.session(kind)
      const { rows } = await d.turn(`resident:${kind}:${rep}`, s.id, kind, 'first', OK)
      if (kind === 'none') await d.host.rpc('prefs.set', { patch: { sessionTools: true } })
      const first = rows[0]
      if (first) {
        runs.push(total(first.usage))
        if (first.counted) ours.push(first.counted.sent - first.counted.withoutOurs)
        chars = first.chars
        if (rep === 0) walk.push(first)
      }
      log(`${d.cli} resident ${kind} #${rep + 1}: ${first ? total(first.usage) : 'no request'}`)
      if (!(await d.remove(s.id))) {
        log(`${d.cli} could not delete the ${kind} session; one repetition only`)
        break
      }
    }
    out[kind] = { runs, median: median(runs), delta: null, ...(ours.length ? { ours: median(ours) } : {}), centraluChars: chars?.centralu, toolsChars: chars?.tools, systemChars: chars?.system }
  }
  const none = out.none?.median
  for (const r of Object.values(out)) r.delta = LIVE && none ? r.median - none : null
  if (LIVE) (summary.resident ??= {})[d.cli] = out
  else (summary.prefixWalk ??= {})['first request per session kind'] = walk
}

/** The scripted session for the cache: every event the issue names that a driver can cause */
async function cachePhase(d: Driver): Promise<void> {
  const reps: RequestRow[][] = []
  const ops = d.w.pThere.name as string
  const app = `${ops}/counter`
  for (let rep = 0; rep < (LIVE ? REPS : 1); rep++) {
    const key = `cache:${rep}`
    const rows: RequestRow[] = []
    d.host.approvals = (e) => (e.detail?.kind === 'project_access' ? 'always' : 'deny')
    const s = await d.session('session')
    const step = async (name: string, event: string, text: string, fake?: Parameters<ApiRecorder['queue']>) => {
      const r = await d.turn(key, s.id, name, event, text, { fake })
      rows.push(...r.rows)
      log(`${d.cli} cache #${rep + 1} ${name}: ${r.rows.map((x) => total(x.usage)).join(', ') || 'no request'}`)
    }
    await step('first', 'first', OK)
    await step('steady', 'next turn', OK)
    await step('help', 'next turn', 'Call the app tool with action "help" and tell me in one sentence what it covers.', [
      call('mcp__centralu__app', { action: 'help' }),
      say('It covers apps.'),
    ])
    await step('find app', 'next turn', 'Use the app tool to find the counter app from my other project. Do not call its tools yet; just say you found it.', [
      call('mcp__centralu__app', { action: 'find', args: { words: 'counter' } }),
      say('Found.'),
    ])
    await step('first app call', 'first call of an app', "Call the counter app's peek tool through the app tool and tell me what it says.", [
      call('mcp__centralu__app', { action: 'call', args: { app, tool: 'peek', input: {} } }),
      say('It says peeked.'),
    ])
    await step('app call again', 'next turn', 'Peek at the counter app once more.', [call('mcp__centralu__app', { action: 'call', args: { app, tool: 'peek', input: {} } }), say('Peeked.')])
    await step('after app', 'next turn', OK)
    await d.host.rpc('agents.updateSettings', { sessionId: s.id, permissionPreset: 'auto' })
    await step('preset change', 'preset changed (normal → auto)', OK)
    await d.host.rpc('agents.restartSession', { sessionId: s.id })
    await step('restart', 'session restarted', OK)
    await d.host.stop()
    await d.host.start()
    await step('woken', 'woken (host restarted, session resumed)', OK)
    if (d.changeModel) {
      await d.host.rpc('agents.updateSettings', { sessionId: s.id, model: d.changeModel })
      await step('model change', `model changed (→ ${d.changeModel})`, OK)
      if (d.model) await d.host.rpc('agents.updateSettings', { sessionId: s.id, model: d.model })
    }
    reps.push(rows)
    await d.remove(s.id)
  }
  if (LIVE) (summary.cache ??= {})[d.cli] = reps.map((rows) => withLoss(rows))
  else (summary.prefixWalk ??= {})['scripted session (cache)'] = reps[0] ?? []
}

/** Tool results over a longer session: what each result adds to every later request */
async function resultsPhase(d: Driver, seed: Json): Promise<void> {
  d.host.approvals = () => 'deny'
  const s = await d.session('session')
  const key = 'results'
  const rows: RequestRow[] = []
  const steps: [string, string, Parameters<ApiRecorder['queue']>][] = [
    ['first', OK, []],
    ['list sessions', 'List the other sessions in this project with the sessions tool (action find). One line each.', [call('mcp__centralu__sessions', { action: 'find' }), say('Listed.')]],
    ['read a session', `Read the conversation of the session "${seed.name}" with the sessions tool (action read) and summarise it in one line.`, [
      call('mcp__centralu__sessions', { action: 'read', args: { id: String(seed.id) } }),
      say('Read.'),
    ]],
    ['search', "Search this project's past conversations for backup with the sessions tool (action find), and tell me what you found in one line.", [
      call('mcp__centralu__sessions', { action: 'find', args: { words: 'backup' } }),
      say('Found.'),
    ]],
    ['search again', 'Search for pg_dump the same way too, one line.', [call('mcp__centralu__sessions', { action: 'find', args: { words: 'pg_dump' } }), say('Found.')]],
    ['guide', 'Read the app guide with the app tool (action guide, no topic) and name its sections in one line.', [call('mcp__centralu__app', { action: 'guide' }), say('Sections.')]],
    ['last', OK, []],
  ]
  for (const [name, text, fake] of steps) {
    const r = await d.turn(key, s.id, name, name === 'first' ? 'first' : 'next turn', text, { fake })
    rows.push(...r.rows)
  }
  await d.remove(s.id)
  let prev: Usage | null = null
  const out = rows.map((r) => {
    const added = prev && r.usage ? total(r.usage) - total(prev) - prev.output : null
    if (r.usage) prev = r.usage
    return { ...r, total: total(r.usage), added }
  })
  if (LIVE) (summary.results ??= {})[d.cli] = out
  else (summary.prefixWalk ??= {})['tool results (characters)'] = out
}

/** A call as the action it stands for, and the arguments it gave that action */
type Resolved = Call & { bare: string; inner: unknown }

/**
 * Each call as `<tool>.<action>` (#2633): `sessions.read`, and a command of the `centralu` tool as `centralu.<command>`; any
 * other call as its own name. A Codex command call arrives named as its command (codex/items.ts reads it off the item), and
 * a Codex call made from inside its `exec` tool carries no arguments, so its action is unknown: the tool's name alone.
 */
function resolveCall(c: Call): Resolved {
  const name = bareName(c.name)
  const a = typeof c.args === 'object' && c.args !== null ? (c.args as Json) : null
  if ((COMMAND_NAMES as readonly string[]).includes(name)) return { ...c, bare: `centralu.${name}`, inner: a ? argsObject(a.args) : undefined }
  const action = typeof a?.action === 'string' ? a.action.trim() : null
  if (!(TOOL_NAMES as readonly string[]).includes(name) || action === null) return { ...c, bare: name, inner: undefined }
  return { ...c, bare: `${name}.${action}`, inner: argsObject(a?.args) }
}

/** The calls that look for a tool rather than use one: Claude's tool search, and any tool's `help` */
const isDiscovery = (bare: string) => bare === 'ToolSearch' || bare.endsWith('.help')

/** Whether a call is one an expectation names: exactly, or by its tool when the call's action could not be read */
const answers = (bare: string, expect: string) => bare === expect || (!bare.includes('.') && expect.startsWith(`${bare}.`))

/** Whether a call is to Centralu's tools, by either CLI's name for it */
const isOurs = (name: string) =>
  name.startsWith('mcp__centralu__') || (TOOL_NAMES as readonly string[]).includes(name) || (COMMAND_NAMES as readonly string[]).includes(name)

/**
 * Leaves the world as a fresh assistant prompt found it (#512): every session but the seed, every app but the
 * counter, and every proposal waiting on the person go. What one run made (an app id, a skill name) would
 * otherwise turn the next run's first call into a refusal.
 */
async function tidy(d: Driver, keep: string[]): Promise<void> {
  const host = d.host
  /*
   * Stopped before they are deleted: a builder the Assistant stood up and handed work to runs on the
   * CLI's default model under the person's own settings, and in the first runs one went on working after its turn
   */
  const others = ((await host.rpc('sessions.list', {}).catch(() => [])) as unknown as Json[]).filter((s) => !keep.includes(s.id))
  for (const s of others) await host.rpc('agents.interrupt', { sessionId: s.id }).catch(() => {})
  for (const s of others) await d.remove(s.id)
  for (const a of (await host.rpc('apps.list', {}).catch(() => [])) as unknown as Json[]) {
    if (a.appId === 'counter') continue
    // A project's app is part of its repository, which the host does not delete: the scratch project's folder goes instead
    if (a.projectId) {
      const project = [d.w.pHere, d.w.pThere].find((p) => p.id === a.projectId)
      if (project) rmSync(join(project.path as string, '.centralu', 'apps', String(a.appId)), { recursive: true, force: true })
      continue
    }
    await host.rpc('apps.remove', { appId: a.appId, projectId: null }).catch((e) => log(`could not remove app ${a.appId}: ${e}`))
  }
  for (const p of ((await host.rpc('agents.skillProposals', {}).catch(() => ({ proposals: [] }))).proposals ?? []) as Json[]) {
    await host.rpc('agents.resolveSkillProposal', { name: p.name, approve: false }).catch(() => {})
  }
  for (const p of ((await host.rpc('agents.mcpProposals', {}).catch(() => ({ proposals: [] }))).proposals ?? []) as Json[]) {
    await host.rpc('agents.resolveMcpProposal', { name: p.name, approve: false }).catch(() => {})
  }
}

/** Tool selection on the fixed prompts: right tool, none, wrong; steps; first-try argument validity */
async function selectionPhase(d: Driver, seed: Json): Promise<void> {
  const out: NonNullable<Summary['selection']>[Cli] = {}
  const fill = (t: string) => t.replaceAll('{project}', d.w.pHere.name).replaceAll('{other}', d.w.pThere.name).replaceAll('{seed}', seed.name)
  // Nothing a selection turn asks for is carried out beyond the tool call itself: consent and other approvals are declined
  d.host.approvals = () => 'deny'
  let assistant: Json | null = null
  for (const p of PROMPTS.selection) {
    const matches = (bare: string) => p.expect.some((e) => answers(bare, e))
    const runs: SelectionRun[] = []
    for (let rep = 0; rep < REPS; rep++) {
      let s: Json
      if (p.role === 'assistant' && p.fresh && assistant) {
        await d.remove(assistant.id)
        assistant = null
      }
      if (p.role === 'assistant') s = assistant ??= await d.session('assistant')
      else s = await d.session('session')
      if (PROMPTS.preset && s.permissionPreset !== PROMPTS.preset) {
        await d.host.rpc('agents.updateSettings', { sessionId: s.id, permissionPreset: PROMPTS.preset })
        s.permissionPreset = PROMPTS.preset
      }
      const { calls: made, rows } = await d.turn(`select:${p.id}:${rep}`, s.id, p.id, 'selection', fill(p.prompt))
      const calls = made.map(resolveCall)
      const mine = calls.filter((c) => isOurs(bareName(c.name)) && !isDiscovery(c.bare))
      const firstExpected = calls.findIndex((c) => matches(c.bare))
      const first = firstExpected >= 0 ? calls[firstExpected]! : null
      const schema = first ? CALLS[p.role][first.bare] : undefined
      const verdict: SelectionRun['verdict'] = p.expect.length === 0 ? (mine.length ? 'wrong' : 'right') : !mine.length ? 'none' : matches(mine[0]!.bare) ? 'right' : 'wrong'
      const lossy = withLoss(rows)
      runs.push({
        called: calls.filter((c) => isOurs(bareName(c.name)) || isDiscovery(c.bare)).map((c) => c.bare),
        calls: calls.length,
        verdict,
        steps: first ? firstExpected + 1 : null,
        /*
         * The action's arguments against its schema as the model is shown it (strict: a key it does not list is wrong), the
         * check the host makes. Claude's arguments are read from the API (recorder); a Codex call made from inside its `exec`
         * tool carries none, and only `firstOk` says how it went
         */
        firstArgsValid: first && schema && first.inner !== undefined ? schema.strict().safeParse(first.inner).success : null,
        firstArgs: first?.inner ?? null,
        firstOk: first ? first.ok : null,
        reached: first !== null,
        discovery: calls.filter((c) => isDiscovery(c.bare)).length,
        requests: rows.length,
        tokens: rows.reduce((n, r) => n + total(r.usage), 0),
        output: rows.reduce((n, r) => n + (r.usage?.output ?? 0), 0),
        cacheWrite: rows.reduce((n, r) => n + (r.usage?.cacheWrite ?? 0), 0),
        uncached: rows.reduce((n, r) => n + (r.usage?.input ?? 0), 0),
        rebuilds: lossy.filter((r, i) => i > 0 && r.lost !== null && r.lost > REBUILD_TOKENS).length,
      })
      log(`${d.cli} select ${p.id} #${rep + 1}: ${verdict} [${calls.map((c) => c.bare).join(' > ')}]`)
      if (p.role !== 'assistant') await d.remove(s.id)
      else if (p.fresh) await tidy(d, [seed.id as string, s.id as string])
    }
    out[p.id] = { role: p.role, expect: p.expect, runs }
  }
  if (assistant && PROMPTS.selection.some((p) => p.fresh)) await d.remove(assistant.id)
  ;(summary.selection ??= {})[d.cli] = out
}

async function measure(cli: Cli): Promise<void> {
  if (!versions[cli]) {
    log(`${cli}: not installed, skipped`)
    return
  }
  if (cli === 'codex' && !LIVE) {
    // There is no fake API for Codex to talk to: its dry numbers are the definitions above (#513, docs/tool-cost.md)
    log('codex: dry mode measures its definitions only')
    return
  }
  const recorder = cli === 'claude' ? new ApiRecorder(LIVE ? 'forward' : 'fake') : null
  await recorder?.start()
  const w = await world(cli, recorder)
  const d = new Driver(cli, w, recorder)
  try {
    const m = await modelsFor(cli, w.host)
    d.model = m.model
    d.changeModel = m.change
    raw.models[cli] = m
    log(`${cli}: ${LIVE ? 'live' : 'dry'}, model ${d.model ?? '(default)'}, model change to ${d.changeModel ?? '(none)'}, ${REPS} repetitions`)
    // The conversation the reading tools find: one short turn in the project
    const seed = await d.session('session')
    await w.host.rpc('sessions.rename', { sessionId: seed.id, name: 'backup-notes' })
    await d.turn('seed', seed.id, 'seed', 'first', PROMPTS.seed)
    seed.name = 'backup-notes'
    if (PHASES.has('resident')) await residentPhase(d)
    if (PHASES.has('cache')) await cachePhase(d)
    if (PHASES.has('results')) await resultsPhase(d, seed)
    if (PHASES.has('selection') && LIVE) await selectionPhase(d, seed)
    raw.approvals.push(...w.host.answered.map((a) => ({ cli, ...a })))
  } finally {
    await w.host.stop()
    await recorder?.stop()
    if (recorder) raw.claudeRequests.push(...recorder.requests)
    if (!opt.keep) rmSync(w.root, { recursive: true, force: true })
    else log(`kept ${w.root}`)
  }
}

for (const cli of CLIS) await measure(cli)

printSummary(summary)
const out = opt.out ?? join(tmpdir(), `measure-tools-${LIVE ? 'live' : 'dry'}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
writeFileSync(
  out,
  JSON.stringify({ meta: { mode: LIVE ? 'live' : 'dry', at: new Date().toISOString(), commit, versions, reps: REPS, clis: CLIS, prompts: PROMPTS }, summary, raw }, null, 1),
)
console.log(`\nwrote ${out}`)
process.exit(0)
