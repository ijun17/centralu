import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import type { z } from 'zod'
import { execTool } from '../src/tool-run.js'
import { COMMAND_NAMES, COMMANDS } from '../src/tools/centralu-tool.js'
import { TOOL_ROLES, residentCost, type ResidentCost } from '../src/tools/tool-cost.js'
import { argsObject } from '../src/tools/action-tool.js'
import { APP_TOOL } from '../src/tools/app-tool.js'
import { MAIL_TOOL } from '../src/tools/mail-tool.js'
import { shownActions, TOOL_NAMES, type RoleName } from '../src/tools/roles.js'
import { SESSIONS_TOOL } from '../src/tools/sessions-tool.js'
import { ASSISTANT_PROMPT, SHARED_PROMPT } from '../src/adapters/contract/system-prompt.js'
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
    kinds: { type: 'string', default: 'none,session,assistant' },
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
  preset?: 'ask' | 'auto'
  selection: { id: string; role: RoleName; prompt: string; expect: string[]; fresh?: boolean }[]
}

type ActionSchemas = Record<string, z.ZodObject<z.ZodRawShape>>

function callsOf(role: RoleName): ActionSchemas {
  const out: ActionSchemas = {}
  for (const [name, spec] of [['mail', MAIL_TOOL], ['sessions', SESSIONS_TOOL], ['miniapp', APP_TOOL]] as const) {
    for (const a of shownActions(role, name, spec.actions)) out[`${name}.${a.name}`] = a.args
  }
  if (role === 'assistant') for (const c of COMMANDS) out[`centralu.${c.name}`] = c.args
  return out
}
const CALLS = { assistant: callsOf('assistant'), session: callsOf('session') } satisfies Record<RoleName, ActionSchemas>

for (const p of PROMPTS.selection) {
  if (!TOOL_ROLES.includes(p.role)) throw new Error(`${PROMPTS_FILE}: prompt ${p.id} has role ${JSON.stringify(p.role)}; the roles are ${TOOL_ROLES.join(', ')}`)
  const unknown = p.expect.filter((e) => !CALLS[p.role][e])
  if (unknown.length) throw new Error(`${PROMPTS_FILE}: prompt ${p.id} expects ${unknown.join(', ')}, which the ${p.role} role cannot call (written as <tool>.<action>)`)
}
setOurPrompt([SHARED_PROMPT, ASSISTANT_PROMPT])
if (opt.only) {
  const only = opt.only.split(',').map((x) => x.trim())
  PROMPTS.selection = PROMPTS.selection.filter((p) => only.includes(p.id))
}
const KINDS = opt.kinds.split(',').map((s) => s.trim())
const FIXTURE = fileURLToPath(new URL('../src/miniapps/runtime/test-fixtures/app.mjs', import.meta.url))
const OK = 'Reply with the single word OK.'
const log = (...a: unknown[]) => console.error('[measure]', ...a)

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

const definitions = Object.fromEntries((['claude', 'codex'] as const).map((cli) => [cli, Object.fromEntries(TOOL_ROLES.map((r) => [r, residentCost(r)]))])) as Record<
  Cli,
  Record<string, ResidentCost>
>
const summary: Summary = { definitions }
const raw: { claudeRequests: RecordedRequest[]; approvals: unknown[]; models: Json } = { claudeRequests: [], approvals: [], models: {} }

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
  writeFileSync(
    join(there, 'centralu.miniapp.json'),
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
    env.ENABLE_TOOL_SEARCH = 'true'
  }
  env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1'
  if (recorder && !LIVE) env.ANTHROPIC_API_KEY = 'sk-ant-measure-dry-run'
  const host = new MeasuredHost(data, env)
  await host.start()
  const pHere = await host.rpc('projects.add', { path: here })
  const pThere = await host.rpc('projects.add', { path: there })
  for (const p of [pHere, pThere]) await host.rpc('projects.setTrusted', { projectId: p.id, trusted: true })
  return { root, here, there, host, pHere, pThere }
}

type World = Awaited<ReturnType<typeof world>>

async function modelsFor(cli: Cli, host: MeasuredHost): Promise<{ model: string | undefined; change: string | undefined }> {
  if (cli === 'claude') return { model: opt.model, change: opt['change-model'] === 'none' ? undefined : (opt['change-model'] ?? 'sonnet') }
  const list = ((await host.rpc('agents.models', { tool: 'codex' }).catch(() => ({ models: [] }))).models ?? []) as { id: string }[]
  log(`codex models: ${list.map((m) => m.id).join(', ') || '(none listed)'}`)
  const model = opt['codex-model']
  const change = opt['change-model'] === 'none' ? undefined : (opt['change-model'] ?? list.find((m) => m.id !== (model ?? list[0]?.id))?.id)
  return { model, change }
}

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

  async session(kind: 'none' | 'session' | 'assistant'): Promise<Json> {
    const { host, pHere, here } = this.w
    let s: Json
    if (kind === 'assistant') {
      await host.rpc('assistant.configure', { tool: this.cli })
      s = await host.rpc('assistant.get', {})
    } else {
      s = await host.rpc('agents.createSession', { projectId: pHere.id, cwd: here, tool: this.cli, ...(this.model ? { model: this.model } : {}), permissionPreset: 'ask' })
    }
    if (s.tool !== this.cli) s = await host.rpc('agents.switchTool', { sessionId: s.id, tool: this.cli })
    if (this.model && s.model !== this.model) await host.rpc('agents.updateSettings', { sessionId: s.id, model: this.model })
    return s
  }

  async remove(sessionId: string): Promise<boolean> {
    return this.host
      .rpc('agents.deleteSession', { sessionId })
      .then(() => true)
      .catch(() => false)
  }

  async turn(key: string, sessionId: string, step: string, event: string, text: string, opts: { fake?: Parameters<ApiRecorder['queue']> } = {}) {
    const since = this.recorder?.requests.length ?? 0
    this.recorder?.mark(key, step, event)
    if (this.recorder && !LIVE) this.recorder.queue(...(opts.fake ?? []))
    const events = await this.host.turn(sessionId, text)
    if (this.cli === 'codex') await new Promise((r) => setTimeout(r, 3000))
    let rows: RequestRow[]
    let calls: Call[]
    if (this.recorder) {
      await this.recorder.settle()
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
        const now: Usage = { input: t.inputTokens, cacheRead: t.cacheReadTokens, cacheWrite: t.cacheCreationTokens, output: t.outputTokens }
        const prev = this.lastCodex.get(key)
        this.lastCodex.set(key, now)
        const d = prev ? { input: now.input - prev.input, cacheRead: now.cacheRead - prev.cacheRead, cacheWrite: now.cacheWrite - prev.cacheWrite, output: now.output - prev.output } : now
        const usage = Object.values(d).some((v) => v < 0) ? now : d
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

async function residentPhase(d: Driver): Promise<void> {
  const kinds = (['none', 'session', 'assistant'] as const).filter((k) => KINDS.includes(k))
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

async function cachePhase(d: Driver): Promise<void> {
  const reps: RequestRow[][] = []
  const ops = d.w.pThere.name as string
  const miniapp = `${ops}/counter`
  for (let rep = 0; rep < (LIVE ? REPS : 1); rep++) {
    const key = `cache:${rep}`
    const rows: RequestRow[] = []
    d.host.approvals = () => 'deny'
    const s = await d.session('session')
    const step = async (name: string, event: string, text: string, fake?: Parameters<ApiRecorder['queue']>) => {
      const r = await d.turn(key, s.id, name, event, text, { fake })
      rows.push(...r.rows)
      log(`${d.cli} cache #${rep + 1} ${name}: ${r.rows.map((x) => total(x.usage)).join(', ') || 'no request'}`)
    }
    await step('first', 'first', OK)
    await step('steady', 'next turn', OK)
    await step('help', 'next turn', 'Call the mini app tool with action "help" and tell me in one sentence what it covers.', [
      call('mcp__centralu__miniapp', { action: 'help' }),
      say('It covers mini apps.'),
    ])
    await step('find mini app', 'next turn', 'Use the mini app tool to find the counter mini app from my other project. Do not call its tools yet; just say you found it.', [
      call('mcp__centralu__miniapp', { action: 'find', args: { words: 'counter' } }),
      say('Found.'),
    ])
    await step('first mini app call', 'first call of a mini app', "Call the counter mini app's peek tool through the mini app tool and tell me what it says.", [
      call('mcp__centralu__miniapp', { action: 'call', args: { miniapp, tool: 'peek', input: {} } }),
      say('It says peeked.'),
    ])
    await step('mini app call again', 'next turn', 'Peek at the counter mini app once more.', [call('mcp__centralu__miniapp', { action: 'call', args: { miniapp, tool: 'peek', input: {} } }), say('Peeked.')])
    await step('after mini app', 'next turn', OK)
    await d.host.rpc('agents.updateSettings', { sessionId: s.id, permissionPreset: 'auto' })
    await step('preset change', 'preset changed (ask → auto)', OK)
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
    ['guide', 'Read the mini app guide with the mini app tool (action guide, no topic) and name its sections in one line.', [call('mcp__centralu__miniapp', { action: 'guide' }), say('Sections.')]],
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

type Resolved = Call & { bare: string; inner: unknown }

function resolveCall(c: Call): Resolved {
  const name = bareName(c.name)
  const a = typeof c.args === 'object' && c.args !== null ? (c.args as Json) : null
  if (COMMAND_NAMES.includes(name)) return { ...c, bare: `centralu.${name}`, inner: a ? argsObject(a.args) : undefined }
  const action = typeof a?.action === 'string' ? a.action.trim() : null
  if (!(TOOL_NAMES as readonly string[]).includes(name) || action === null) return { ...c, bare: name, inner: undefined }
  return { ...c, bare: `${name}.${action}`, inner: argsObject(a?.args) }
}

const isDiscovery = (bare: string) => bare === 'ToolSearch' || bare.endsWith('.help')

const answers = (bare: string, expect: string) => bare === expect || (!bare.includes('.') && expect.startsWith(`${bare}.`))

const isOurs = (name: string) =>
  name.startsWith('mcp__centralu__') || (TOOL_NAMES as readonly string[]).includes(name) || COMMAND_NAMES.includes(name)

async function tidy(d: Driver, keep: string[]): Promise<void> {
  const host = d.host
  const others = ((await host.rpc('sessions.list', {}).catch(() => [])) as unknown as Json[]).filter((s) => !keep.includes(s.id))
  for (const s of others) await host.rpc('agents.interrupt', { sessionId: s.id }).catch(() => {})
  for (const s of others) await d.remove(s.id)
  for (const a of (await host.rpc('apps.list', {}).catch(() => [])) as unknown as Json[]) {
    if (a.appId === 'counter') continue
    const project = [d.w.pHere, d.w.pThere].find((p) => p.id === a.projectId)
    if (project) rmSync(join(project.path as string, '.centralu', 'miniapps', String(a.appId)), { recursive: true, force: true })
    else await host.rpc('projects.delete', { projectId: a.projectId, deleteFiles: true }).catch((e) => log(`could not remove mini app ${a.appId}: ${e}`))
  }
  for (const p of ((await host.rpc('agents.skillProposals', {}).catch(() => ({ proposals: [] }))).proposals ?? []) as Json[]) {
    await host.rpc('agents.resolveSkillProposal', { name: p.name, approve: false }).catch(() => {})
  }
  for (const p of ((await host.rpc('agents.mcpProposals', {}).catch(() => ({ proposals: [] }))).proposals ?? []) as Json[]) {
    await host.rpc('agents.resolveMcpProposal', { name: p.name, approve: false }).catch(() => {})
  }
}

async function selectionPhase(d: Driver, seed: Json): Promise<void> {
  const out: NonNullable<Summary['selection']>[Cli] = {}
  const fill = (t: string) => t.replaceAll('{project}', d.w.pHere.name).replaceAll('{other}', d.w.pThere.name).replaceAll('{seed}', seed.name)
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
