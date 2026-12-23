#!/usr/bin/env -S npx tsx
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AcpAdapter } from '../packages/agent-host/src/adapters/acp/adapter.js'
import { ClaudeAdapter } from '../packages/agent-host/src/adapters/claude/index.js'
import { CodexAdapter } from '../packages/agent-host/src/adapters/codex/index.js'
import { runGit } from '../packages/agent-host/src/dev-services/git-exec.js'
import { drive, scenariosFor, type Scenario } from '../packages/agent-host/src/adapters/frames/scenarios.test-helpers.js'
import type { AgentAdapter, AgentProcess, AgentSpawnSpec, CreateSessionOpts } from '../packages/agent-host/src/adapters/contract.js'
import { grokProfile } from '../packages/agent-host/src/adapters/grok/index.js'
import { grokHome } from '../packages/agent-host/src/adapters/grok/install.js'
import { realOs } from '../packages/agent-host/src/os/real.js'
import { spawnLocalAgent } from '../packages/agent-host/src/adapters/local-process.js'
import { openCodeProfile } from '../packages/agent-host/src/adapters/opencode/index.js'
import { startBridgeHost, type BridgeHost } from './frames-bridge-host.mts'
import { AGY_MODEL, signedInAgy, temporaryAgy } from './frames-record-agy.mts'
import { rateLimitedApi, removeDir, temporaryClaudeConfig, temporaryCodexHome } from './frames-record-kit.mts'
import { scrub } from './frames-scrub.mts'

const ADAPTERS = fileURLToPath(new URL('../packages/agent-host/src/adapters/', import.meta.url))
const TOOLS = ['opencode', 'claude', 'codex', 'antigravity', 'grok']
const ACP_TOOLS = ['opencode', 'antigravity', 'grok']

class RecordingAdapter extends AcpAdapter {
  readonly tool = 'recording'
}

const CLAUDE_MODEL = 'haiku'
const CODEX_MODEL = 'gpt-5.6-luna'

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  const takeFlag = (name: string): string | null => {
    const at = args.indexOf(name)
    if (at < 0) return null
    const value = args.splice(at, 2)[1]
    return value && !value.startsWith('--') ? value : ''
  }
  const keepRaw = takeFlag('--raw')
  const agyData = takeFlag('--agy-data')
  const [tool, ...names] = args
  if (!tool || !TOOLS.includes(tool) || keepRaw === '' || agyData === '' || (agyData !== null && tool !== 'antigravity')) {
    console.error('usage: frames-record.mts <opencode | claude | codex | antigravity | grok> [scenario ...] [--raw <folder>] [--agy-data <folder>]')
    return 2
  }
  let signedIn: ReturnType<typeof signedInAgy> | null = null
  try {
    signedIn = agyData === null ? null : signedInAgy(agyData)
  } catch (e) {
    console.error(`[record] ${(e as Error).message}`)
    return 2
  }
  const agyCli = tool === 'antigravity' && !signedIn
  const wanted = (s: { name: string }) => names.length === 0 || names.includes(s.name)
  const chosen: { name: string; drive: Scenario }[] = scenariosFor(tool).filter(wanted).map((drive) => ({ name: drive.name, drive }))
  const unknown = names.filter((n) => !chosen.some((s) => s.name === n))
  if (unknown.length > 0) {
    console.error(`[record] no scenario for ${tool} named ${unknown.join(', ')}`)
    return 2
  }
  if (signedIn && chosen.some((s) => s.drive.signedOut)) {
    console.error('[record] a signed-out scenario cannot run on the signed-in install of --agy-data: name the others')
    return 2
  }
  const data = mkdtempSync(join(tmpdir(), 'frames-data-'))
  process.env.CC_DATA_DIR = data
  let codexHome: ReturnType<typeof temporaryCodexHome> | null = null
  const api = chosen.some((s) => s.drive.provider) ? await rateLimitedApi() : null
  if (api && chosen.some((s) => !s.drive.provider)) {
    await api.close()
    console.error('[record] a scenario on the local API (`provider`) records alone: name it by itself')
    return 2
  }
  let agy: ReturnType<typeof temporaryAgy> | null = null
  if (tool === 'opencode') for (const [name, folder] of [['XDG_CONFIG_HOME', 'config'], ['XDG_DATA_HOME', 'data'], ['XDG_STATE_HOME', 'state'], ['XDG_CACHE_HOME', 'cache']] as const) process.env[name] = join(data, 'opencode', folder)
  const openCodeConfig = process.env.OPENCODE_CONFIG_CONTENT
  let claudeConfig: { finish(): void; mcpConfig(): string } | null = null
  let failed = 0
  let cliOut: string | undefined
  const stop = () => {
    codexHome?.finish()
    claudeConfig?.finish()
    agy?.finish()
    rmSync(data, { recursive: true, force: true })
    process.exit(130)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    codexHome = tool === 'codex' ? temporaryCodexHome(data, !api) : null
    claudeConfig = tool === 'claude' ? temporaryClaudeConfig(data) : null
    for (const scenario of chosen) {
      codexHome?.settings(scenario.drive.settings === 'mcp' ? 'mcp' : undefined, scenario.drive.provider ? api?.url : undefined)
      const cwd = realpathSync(mkdtempSync(join(tmpdir(), `frames-record-${scenario.name}-`)))
      const raw = keepRaw ? join(keepRaw, scenario.name) : mkdtempSync(join(tmpdir(), 'frames-raw-'))
      process.env.CC_RECORD_FRAMES = raw
      let last: AgentProcess | null = null
      const spawn = (spec: AgentSpawnSpec) => (last = spawnLocalAgent(tool === 'claude' ? claudeFlags(spec, scenario.drive.settings, claudeConfig) : tool === 'grok' ? grokAway(spec, data, scenario.drive.signedOut === true) : spec))
      agy = agyCli ? temporaryAgy(data, scenario.name, scenario.drive.signedOut === true) : null
      const adapter = signedIn?.(spawn) ?? agy?.adapter(spawn) ?? adapterFor(tool, spawn)
      const version = (await adapter.installedVersion?.()) ?? 'unknown'
      const asked = api?.requests() ?? 0
      const sessionId = `record-${scenario.name}`
      process.env.CC_RECORD_LOOKUPS_AS = sessionId
      let bridge: BridgeHost | null = null
      const outside: string[] = []
      const seeded: string[] = []
      try {
        const run: { preset?: string } = runAs(tool, scenario.drive)
        const toolModel = tool === 'opencode' ? scenario.drive.modelFor?.[tool] : undefined
        if (tool === 'opencode') {
          const config = toolModel ? JSON.stringify({ model: toolModel }) : openCodeConfig
          if (config === undefined) delete process.env.OPENCODE_CONFIG_CONTENT
          else process.env.OPENCODE_CONFIG_CONTENT = config
        }
        const given = ACP_TOOLS.includes(tool) ? scenario.drive.session?.() : undefined
        if (given?.centraluTools) bridge = await startBridgeHost(given.centraluTools)
        const session = { ...sessionFor(tool, spawn).session, ...(signedIn ? { model: AGY_MODEL } : {}), ...(bridge ? { centraluBridge: { url: bridge.url, token: bridge.token } } : {}) }
        const events = await drive(adapter, run as Scenario, cwd, sessionId, 300_000, () => last?.kill('SIGKILL'), { seed: (files: Record<string, string | Buffer>) => (seeded.push(...Object.keys(files)), outside.push(...seedFiles(cwd, files))), tool, session })
        const files = readdirSync(raw)
          .filter((n) => n.startsWith(`${sessionId}.`))
          .sort((a, b) => Number(a.split('.').at(-2)) - Number(b.split('.').at(-2)))
        const frames = files.flatMap((file) => readFileSync(join(raw, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)))
        const folder = `${tool === 'claude' ? 'claude-code' : tool}-${version.replace(/^(agent|codex-cli) /, '').split(/[-\s]/)[0]}`
        const dir = agyCli ? join((cliOut ??= mkdtempSync(join(tmpdir(), 'frames-agy-cli-'))), folder) : join(ADAPTERS, ADAPTER_FOLDER[tool] ?? 'acp', 'recordings', folder)
        mkdirSync(dir, { recursive: true })
        const header = { header: { tool, version, model: toolModel ?? scenario.model ?? modelOf(tool), scenario: scenario.name, preset: run.preset ?? 'ask', protocolVersion: 1, os: process.platform, recorded: new Date().toISOString().slice(0, 10) } }
        writeFileSync(join(dir, `${scenario.name}.jsonl`), [header, ...bridgeAsPlaceholders(scrub(frames, cwd))].map((l) => JSON.stringify(l)).join('\n') + '\n')
        console.log(`[record] ${tool} ${scenario.name}: ${frames.length} frames, ${events.length} events -> ${dir}`)
        if (scenario.drive.provider && api?.requests() === asked) throw new Error('the tool never asked the local API: the recording is not of it (kept to read)')
        const left = foldersLeft(cwd, seeded)
        if (left.length > 0) throw new Error(`the tool left folders in the working folder that the scenario did not ask for: ${left.join(', ')} (#2320; the recording is kept)`)
      } catch (e) {
        failed++
        console.error(`[record] ${tool} ${scenario.name}: ${(e as Error).message}`)
      } finally {
        for (const path of outside) rmSync(path, { recursive: true, force: true })
        await bridge?.close()
        await removeDir(cwd)
        if (!keepRaw) rmSync(raw, { recursive: true, force: true })
        try {
          agy?.finish()
        } catch (e) {
          console.error(`[record] could not put the sign-in back: ${(e as Error).message}`)
        }
      }
    }
  } finally {
    codexHome?.finish()
    claudeConfig?.finish()
    if (api) console.log(`[record] the rate-limited API answered ${api.requests()} request(s) with 429`)
    await api?.close()
    await removeDir(data)
  }
  return failed ? 1 : 0
}

function modelOf(tool: string): string {
  return { claude: CLAUDE_MODEL, codex: CODEX_MODEL, antigravity: AGY_MODEL }[tool] ?? 'default'
}

function claudeFlags(spec: AgentSpawnSpec, settings: Scenario['settings'], config: { mcpConfig(): string } | null): AgentSpawnSpec {
  if (settings === 'mcp' && config) return { ...spec, args: [...spec.args, '--mcp-config', config.mcpConfig()] }
  if (settings === 'dont-ask') return { ...spec, args: [...spec.args, '--permission-mode', 'dontAsk'] }
  if (settings === 'tasks') return { ...spec, args: [...spec.args, '--tools', 'TaskCreate,TaskUpdate,TaskList'] }
  return spec
}

function grokAway(spec: AgentSpawnSpec, data: string, signedOut: boolean): AgentSpawnSpec {
  const home = join(data, 'grok-run-home')
  mkdirSync(home, { recursive: true })
  const { XAI_API_KEY: _key, ...env } = spec.env
  return { ...spec, env: { ...(signedOut ? env : spec.env), GROK_HOME: signedOut ? join(home, '.grok') : grokHome(realOs()), HOME: home, USERPROFILE: home } }
}

const ADAPTER_FOLDER: Record<string, string> = { claude: 'claude', codex: 'codex', antigravity: 'antigravity' }

function sessionFor(tool: string, spawn: (spec: AgentSpawnSpec) => AgentProcess): { session?: Partial<CreateSessionOpts> } {
  if (tool === 'claude') return { session: { model: CLAUDE_MODEL, noSettingFiles: true, spawn } }
  if (tool === 'codex') return { session: { model: CODEX_MODEL, effort: 'low', spawn } }
  return {}
}

function bridgeAsPlaceholders(frames: unknown[]): unknown[] {
  const places: Record<string, string> = { CC_HOST_URL: 'ws://127.0.0.1:<port>', CC_SESSION_ID: 'session-1' }
  for (const f of frames) {
    const msg = ((f as { msg?: { method?: string; params?: { mcpServers?: unknown } } }).msg ?? {}) as { method?: string; params?: { mcpServers?: unknown } }
    if (msg.method !== 'session/new' && msg.method !== 'session/load') continue
    for (const server of (Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers : []) as { command?: string; args?: string[]; env?: { name: string; value: string }[] }[]) {
      server.command = 'node'
      server.args = ['<bridge>']
      for (const entry of server.env ?? []) if (places[entry.name]) entry.value = places[entry.name]!
    }
  }
  return frames
}

function seedFiles(cwd: string, files: Record<string, string | Buffer>): string[] {
  const outside: string[] = []
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, name)), { recursive: true })
    writeFileSync(join(cwd, name), text)
    if (!realOs().paths.inside(cwd, join(cwd, name))) outside.push(dirname(join(cwd, name)))
  }
  return outside
}

function foldersLeft(cwd: string, seeded: string[]): string[] {
  const asked = new Set(seeded.map((name) => name.split(/[\\/]/)[0]))
  return readdirSync(cwd, { withFileTypes: true }).flatMap((e) => (e.isDirectory() && !asked.has(e.name) ? [e.name] : []))
}

function adapterFor(tool: string, spawn: (spec: AgentSpawnSpec) => AgentProcess): AgentAdapter {
  if (tool === 'claude') return new ClaudeAdapter()
  if (tool === 'codex') return new CodexAdapter({ git: runGit })
  return new RecordingAdapter(tool === 'grok' ? grokProfile() : openCodeProfile(), spawn)
}

function runAs(tool: string, scenario: Scenario): Scenario {
  const preset = scenario.presetFor?.[tool] ?? (scenario.asksForCommands ? 'ask' : undefined)
  return preset ? { ...scenario, preset } : scenario
}

process.exit(await main())
