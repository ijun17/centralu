#!/usr/bin/env -S npx tsx
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { claudeOnTheRealFolder, removeClaudeConversations, removeDir, scriptedApi, temporaryCodexHome } from './frames-record-kit.mts'
import { scrub } from './frames-scrub.mts'
import { PROTOCOL_VERSION } from '../packages/protocol/src/envelope.js'
import { CENTRALU_SCENARIOS } from '../packages/agent-host/src/adapters/codex/centralu-scenarios.test-helpers.js'
import { ClaudeAdapter } from '../packages/agent-host/src/adapters/claude/index.js'
import { CodexAdapter } from '../packages/agent-host/src/adapters/codex/index.js'
import { runGit } from '../packages/agent-host/src/dev-services/git-exec.js'
import { CLAUDE_CENTRALU_SCENARIOS } from '../packages/agent-host/src/adapters/claude/centralu-scenarios.test-helpers.js'
import { keepingPowerShellCacheAtHome } from '../tooling/host-process.test-helpers.js'
import { SCRIPT_HOST_ARGS, SCRIPT_HOST_ENV } from '../packages/agent-host/scripts/host-client.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ADAPTERS = join(ROOT, 'packages/agent-host/src/adapters')

const TOOLS = {
  codex: { prefix: 'codex', model: 'gpt-5.6-luna', effort: 'low' as string | undefined, scenarios: CENTRALU_SCENARIOS.filter((s) => s.script) },
  claude: { prefix: 'claude-code', model: 'haiku', effort: undefined as string | undefined, scenarios: CLAUDE_CENTRALU_SCENARIOS },
}

type Event = { type: string; sessionId?: string; [k: string]: unknown }

class Window {
  readonly events: Event[] = []
  private socket!: WebSocket
  private nextId = 1
  private readonly pending = new Map<string, { resolve(v: unknown): void; reject(e: Error): void }>()
  private readonly listeners = new Set<(e: Event) => void>()

  expected: readonly string[] = []
  readonly unexpected: string[] = []

  private card(e: Event): void {
    const kind = String((e as { detail?: { kind?: string } }).detail?.kind)
    const allow = this.expected.includes(kind)
    if (!allow) this.unexpected.push(kind)
    console.error(`[record] ${allow ? 'allowed' : 'refused'} a card of ${kind}`)
    this.rpc('agents.respondApproval', { sessionId: e.sessionId, requestId: (e as { requestId?: string }).requestId, decision: allow ? 'allow' : 'deny' }).catch((err: Error) => console.error(`[record] the host refused the answer to the card: ${err.message}`))
  }

  async open(port: number, token: string): Promise<void> {
    this.socket = new WebSocket(`ws://127.0.0.1:${port}`)
    await new Promise<void>((resolve, reject) => {
      this.socket.addEventListener('error', () => reject(new Error('the host did not accept the connection')))
      this.socket.addEventListener('open', () => this.socket.send(JSON.stringify({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION })))
      this.socket.addEventListener('message', (m) => {
        const f = JSON.parse(String(m.data)) as { kind: string; id?: string; ok?: boolean; result?: unknown; error?: { message?: string }; event?: Event }
        if (f.kind === 'hello_ok') resolve()
        else if (f.kind === 'res' && f.id) {
          const p = this.pending.get(f.id)
          this.pending.delete(f.id)
          if (f.ok) p?.resolve(f.result)
          else p?.reject(new Error(f.error?.message ?? 'host error'))
        } else if (f.kind === 'event' && f.event) {
          this.events.push(f.event)
          if (f.event.type === 'approval_request') this.card(f.event)
          for (const l of this.listeners) l(f.event)
        }
      })
    })
  }

  rpc<T = unknown>(method: string, params: unknown): Promise<T> {
    const id = String(this.nextId++)
    this.socket.send(JSON.stringify({ kind: 'rpc', id, method, params }))
    return new Promise<T>((resolve, reject) => this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject }))
  }

  waitFor(label: string, pick: (e: Event) => boolean, ms = 300_000): Promise<Event> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners.delete(on)
        reject(new Error(`no ${label} within ${ms} ms`))
      }, ms)
      const on = (e: Event) => {
        if (!pick(e)) return
        clearTimeout(timer)
        this.listeners.delete(on)
        resolve(e)
      }
      this.listeners.add(on)
    })
  }

  close(): void {
    this.socket.close()
  }
}

function startHost(data: string, home: Record<string, string>, raw: string, token: string, started: (child: ChildProcess) => void): Promise<{ child: ChildProcess; port: number }> {
  const child = spawn(process.execPath, ['--import', 'tsx', join(ROOT, 'packages/agent-host/src/main.ts'), ...SCRIPT_HOST_ARGS, '--port', '0', '--db', join(data, 'store.db'), '--watch-parent'], {
    cwd: ROOT,
    env: keepingPowerShellCacheAtHome({ ...process.env, ...SCRIPT_HOST_ENV, CC_DATA_DIR: data, CC_RECORD_FRAMES: raw, ...home, CC_HOST_TOKEN_ON_STDIN: '1' }),
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  started(child)
  child.stdin!.write(`${JSON.stringify({ token })}\n`)
  return new Promise((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => reject(new Error('the host was not ready within 60 s')), 60_000)
    child.once('exit', (code) => reject(new Error(`the host ended (${code}) before it was ready`)))
    child.stdout!.on('data', (d: Buffer) => {
      buffer += String(d)
      for (const line of buffer.split('\n')) {
        try {
          const ready = JSON.parse(line) as { ready?: boolean; port?: number }
          if (ready.ready && ready.port) {
            clearTimeout(timer)
            return resolve({ child, port: ready.port })
          }
        } catch {}
      }
    })
  })
}

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  const rawAt = args.indexOf('--raw')
  const keepRaw = rawAt >= 0 ? args.splice(rawAt, 2)[1] : undefined
  const toolName = args[0] === 'claude' || args[0] === 'codex' ? (args.shift() as 'claude' | 'codex') : 'codex'
  const tool = TOOLS[toolName]
  const chosen = tool.scenarios.filter((s) => args.length === 0 || args.includes(s.name))
  const unknown = args.filter((n) => !chosen.some((s) => s.name === n))
  if (unknown.length > 0) {
    console.error(`[record] no scenario for ${toolName} named ${unknown.join(', ')}`)
    return 2
  }
  let failed = 0
  const data = mkdtempSync(join(tmpdir(), 'frames-data-'))
  let host: ChildProcess | null = null
  const open_: string[] = []
  const forget = () => {
    if (toolName === 'claude') for (const dir of open_) removeClaudeConversations(dir)
  }
  const stop = () => {
    host?.kill('SIGKILL')
    forget()
    for (const dir of [...open_, data]) rmSync(dir, { recursive: true, force: true })
    process.exit(130)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    if (toolName === 'claude') claudeOnTheRealFolder()
    for (const scenario of chosen) {
      const folder = realpathSync(mkdtempSync(join(tmpdir(), `frames-record-${scenario.name}-`)))
      const raw = keepRaw ? join(keepRaw, scenario.name) : mkdtempSync(join(tmpdir(), 'frames-raw-'))
      mkdirSync(raw, { recursive: true })
      open_.push(folder, raw)
      const other = scenario.otherProject ? realpathSync(mkdtempSync(join(tmpdir(), 'frames-record-other-'))) : null
      if (other) open_.push(other)
      const said = (text: string) => (other ? text.replaceAll('{other}', basename(other)) : text)
      const api = scenario.script ? await scriptedApi(scenario.script, said) : null
      if (api) temporaryCodexHome(data, api.url)
      const window = new Window()
      try {
        const token = randomBytes(24).toString('hex')
        const home = join(data, 'home')
        mkdirSync(home, { recursive: true })
        const started = await startHost(data, toolName === 'claude' ? {} : { HOME: home, USERPROFILE: home }, raw, token, (child) => (host = child))
        await window.open(started.port, token)
        const project = await window.rpc<{ id: string }>('projects.add', { path: folder })
        window.expected = scenario.cards ?? []
        if (scenario.trusted) await window.rpc('projects.setTrusted', { projectId: project.id, trusted: true })
        let otherProject: { id: string } | null = null
        if (other) {
          otherProject = await window.rpc<{ id: string }>('projects.add', { path: other })
        }
        const open = async (prompt: string, where?: { projectId: string; cwd: string }): Promise<string> => {
          const made = await window.rpc<{ id?: string; sessionId?: string }>('agents.createSession', { projectId: where?.projectId ?? project.id, cwd: where?.cwd ?? folder, tool: toolName, model: tool.model, ...(tool.effort ? { effort: tool.effort } : {}) })
          const id = made.id ?? made.sessionId!
          await turn(id, prompt)
          return id
        }
        const turn = async (id: string, text: string) => {
          const done = window.waitFor(`the end of the turn "${text.slice(0, 30)}"`, (e) => e.sessionId === id && (e.type === 'turn_complete' || e.type === 'error'))
          await window.rpc('agents.send', { sessionId: id, text })
          const e = await done
          if (e.type === 'error') throw new Error(`the turn "${text.slice(0, 30)}" failed: ${JSON.stringify(e.error)}`)
        }
        for (const helper of scenario.helpers) await open(helper)
        if (scenario.otherSession && other && otherProject) await open(scenario.otherSession, { projectId: otherProject.id, cwd: other })
        const main = await open(said(scenario.turns[0]!))
        for (const text of scenario.turns.slice(1)) await turn(main, said(text))
        await Promise.all((scenario.then ?? []).map((next) => window.waitFor(next.label, (e) => e.sessionId === main && e.type === next.type, 240_000)))
        if (scenario.after) await turn(main, scenario.after)
        if (window.unexpected.length) throw new Error(`the host raised cards the scenario does not expect (refused): ${window.unexpected.join(', ')}`)
        const files = readdirSync(raw).filter((n) => n.startsWith(`${main}.`)).sort((a, b) => Number(a.split('.').at(-2)) - Number(b.split('.').at(-2)))
        const frames = files.flatMap((f) => readFileSync(join(raw, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)))
        const adapter = toolName === 'claude' ? new ClaudeAdapter() : new CodexAdapter({ git: runGit })
        const version = (await adapter.installedVersion()) ?? 'unknown'
        const dir = join(ADAPTERS, toolName, 'recordings', `${tool.prefix}-${version.replace(/^codex-cli /, '').split(/[-\s]/)[0]}`)
        mkdirSync(dir, { recursive: true })
        const header = { header: { tool: toolName, version, scenario: scenario.name, protocolVersion: 1, os: process.platform, recorded: new Date().toISOString().slice(0, 10), host: true } }
        writeFileSync(join(dir, `${scenario.name}.jsonl`), [header, ...scrub(frames, folder, undefined, { cutText: scenario.cutText })].map((l) => JSON.stringify(l)).join('\n') + '\n')
        console.log(`[record] ${toolName} ${scenario.name} (through a host): ${frames.length} frames -> ${dir}`)
      } catch (e) {
        failed++
        console.error(`[record] ${toolName} ${scenario.name}: ${(e as Error).message}`)
      } finally {
        window.close()
        api?.close()
        host?.kill('SIGTERM')
        await new Promise((r) => setTimeout(r, 1500))
        host?.kill('SIGKILL')
        forget()
        await removeDir(folder)
        for (const dir of open_.splice(2)) await removeDir(dir)
        open_.length = 0
        if (!keepRaw) await removeDir(raw)
      }
    }
  } finally {
    await removeDir(data)
  }
  return failed ? 1 : 0
}

process.exit(await main())
