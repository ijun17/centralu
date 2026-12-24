#!/usr/bin/env -S npx tsx
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isObj, str, type Obj } from '../packages/agent-host/src/kernel/json-value.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ADAPTERS = join(ROOT, 'packages/agent-host/src/adapters')

export const CANARY: Record<string, readonly string[]> = {
  claude: ['basic', 'approval', 'thinking', 'interrupt', 'background-agent', 'compact', 'mcp-app'],
  codex: ['basic', 'approval', 'interrupt', 'mcp-call'],
}

export type Rules = {
  read: Readonly<Record<string, readonly string[]>>
  enums: Readonly<Record<string, readonly string[]>>
  optional: Readonly<Record<string, readonly string[]>>
  unordered: readonly string[]
  stateful: readonly string[]
}

const THINKING = ['thinking']
export const RULES: Record<string, Rules> = {
  claude: {
    read: {
      'in system:init': ['session_id', 'model', 'tools', 'mcp_servers', 'slash_commands', 'claude_code_version', 'capabilities'],
      'in assistant:*': ['message.id', 'message.model', 'message.usage', 'message.content[].type', 'message.content[].text', 'message.content[].thinking', 'message.content[].id', 'message.content[].name', 'message.content[].input', 'parent_tool_use_id'],
      'in user:tool_result': ['message.content[].tool_use_id', 'message.content[].content', 'message.content[].is_error', 'tool_use_result', 'parent_tool_use_id'],
      'in stream_event:*': ['event.type', 'parent_tool_use_id'],
      'in stream_event:message_start': ['event.message.id', 'user_message_uuid', 'user_message_uuids'],
      'in stream_event:message_delta': ['event.delta.stop_reason', 'event.usage.output_tokens'],
      'in stream_event:content_block_start/tool_use': ['event.content_block.id', 'event.content_block.name'],
      'in stream_event:content_block_delta/text_delta': ['event.delta.text'],
      'in stream_event:content_block_delta/thinking_delta': ['event.delta.thinking'],
      'in stream_event:content_block_delta/input_json_delta': ['event.delta.partial_json'],
      'in result:*': ['is_error', 'result', 'usage', 'total_cost_usd', 'modelUsage', 'permission_denials', 'user_message_uuid', 'user_message_uuids'],
      'in control_request:can_use_tool': ['request_id', 'request.tool_name', 'request.input', 'request.tool_use_id', 'request.permission_suggestions'],
      'in control_request:mcp_message': ['request_id', 'request.server_name', 'request.message', 'request.message.method', 'request.message.id'],
      'in system:status': ['status', 'user_message_uuids'],
      'in command_lifecycle': ['command_uuid', 'state'],
      'in system:task_started': ['task_id', 'tool_use_id', 'task_type', 'description'],
      'in system:task_updated': ['task_id', 'patch', 'patch.status'],
      'in system:task_notification': ['task_id', 'tool_use_id', 'status', 'summary', 'usage.tool_uses', 'usage.duration_ms'],
      'in system:background_tasks_changed': ['tasks', 'tasks[].task_id', 'tasks[].task_type', 'tasks[].description'],
      'in system:compact_boundary': ['compact_metadata.trigger', 'compact_metadata.pre_tokens', 'compact_metadata.post_tokens'],
      'in rate_limit_event': ['rate_limit_info', 'rate_limit_info.status', 'rate_limit_info.resetsAt', 'rate_limit_info.rateLimitType'],
    },
    enums: {
      'in assistant:*': ['message.stop_reason'],
      'in stream_event:message_delta': ['event.delta.stop_reason'],
      'in result:*': ['stop_reason', 'terminal_reason'],
      'in control_request:can_use_tool': ['request.permission_suggestions[].type', 'request.permission_suggestions[].behavior', 'request.permission_suggestions[].destination'],
      'out control_response:success': ['response.response.behavior'],
      'in system:init': ['permissionMode'],
      'in system:status': ['status'],
      'in command_lifecycle': ['state'],
      'in system:task_started': ['task_type'],
      'in system:task_updated': ['patch.status'],
      'in system:task_notification': ['status'],
      'in system:background_tasks_changed': ['tasks[].task_type'],
      'in system:compact_boundary': ['compact_metadata.trigger'],
    },
    optional: {
      'in assistant:thinking': THINKING,
      'in stream_event:content_block_start/thinking': THINKING,
      'in stream_event:content_block_delta/thinking_delta': THINKING,
      'in stream_event:content_block_delta/signature_delta': THINKING,
      'in system:thinking_tokens': THINKING,
      'in assistant:text': [],
      'in stream_event:content_block_start/text': [],
      'in stream_event:content_block_delta/text_delta': [],
      'in rate_limit_event': [],
      'out control_request:get_context_usage': [],
      'in command_lifecycle': [],
      'in system:commands_changed': [],
    },
    unordered: ['in rate_limit_event', 'out control_request:get_context_usage', 'in control_response:success', 'in command_lifecycle', 'in system:commands_changed', 'in system:thinking_tokens', 'exit'],
    stateful: ['in rate_limit_event'],
  },
  codex: {
    read: {
      'in item/started:*': ['params.item.id', 'params.item.type', 'params.turnId'],
      'in item/completed:*': ['params.item.id', 'params.item.type', 'params.turnId'],
      'in item/completed:agentMessage': ['params.item.text'],
      'in item/completed:commandExecution': ['params.item.command', 'params.item.aggregatedOutput', 'params.item.exitCode', 'params.item.status'],
      'in item/completed:mcpToolCall': ['params.item.server', 'params.item.tool', 'params.item.status', 'params.item.result'],
      'in item/agentMessage/delta': ['params.itemId', 'params.delta'],
      'in item/commandExecution/requestApproval': ['id', 'params.itemId', 'params.command', 'params.turnId'],
      'in turn/completed': ['params.turn.id', 'params.turn.status', 'params.turn.error'],
      'in thread/tokenUsage/updated': ['params.tokenUsage.total', 'params.tokenUsage.last'],
      'in result:thread/start': ['result.thread.id'],
    },
    enums: {
      'in item/started:*': ['params.item.type', 'params.item.status'],
      'in item/completed:*': ['params.item.type', 'params.item.status'],
      'in turn/completed': ['params.turn.status'],
      'in thread/status/changed': ['params.status.type'],
      'out result:item/commandExecution/requestApproval': ['result.decision'],
    },
    optional: {
      'in account/rateLimits/updated': [],
      'in account/updated': [],
      'in remoteControl/status/changed': [],
      'in mcpServer/startupStatus/updated': [],
    },
    unordered: ['in account/rateLimits/updated', 'in account/updated', 'in remoteControl/status/changed', 'in mcpServer/startupStatus/updated', 'in thread/tokenUsage/updated', 'in thread/status/changed', 'exit'],
    stateful: ['in account/rateLimits/updated', 'in account/updated'],
  },
}

export const NO_RULES: Rules = { read: {}, enums: {}, optional: {}, unordered: ['exit'], stateful: [] }

export const kindMatches = (kind: string, key: string) => (key.endsWith('*') ? kind.startsWith(key.slice(0, -1)) : kind === key)
const ruleFor = (table: Readonly<Record<string, readonly string[]>>, kind: string) => Object.entries(table).flatMap(([k, v]) => (kindMatches(kind, k) ? v : []))

const FOLDERS: Record<string, { dir: string; prefix: string }> = {
  claude: { dir: join(ADAPTERS, 'claude', 'recordings'), prefix: 'claude-code-' },
  codex: { dir: join(ADAPTERS, 'codex', 'recordings'), prefix: 'codex-' },
}

export type Frame = { dir: string; msg?: unknown }

const isRpc = (m: Obj) => 'jsonrpc' in m || (typeof m.method === 'string' && !('type' in m)) || ('id' in m && ('result' in m || 'error' in m) && !('type' in m))

const contentKinds = (content: unknown): string => (Array.isArray(content) ? [...new Set(content.map((c) => (isObj(c) ? str(c.type) : typeof c)))].join('+') : typeof content)

export function frameKind(f: Frame, methods: Map<string, string> = new Map()): string {
  if (f.dir === 'exit') return 'exit'
  const m = f.msg
  if (!isObj(m)) return `${f.dir} ${typeof m}`
  if (isRpc(m)) {
    const id = m.id === undefined ? null : `${f.dir === 'in' ? 'out' : 'in'}:${String(m.id)}`
    if (typeof m.method === 'string') {
      if (m.id !== undefined) methods.set(`${f.dir}:${String(m.id)}`, m.method)
      const p = isObj(m.params) ? m.params : {}
      const item = isObj(p.item) ? str(p.item.type) : isObj(p.msg) ? str(p.msg.type) : ''
      return `${f.dir} ${m.method}${item ? `:${item}` : ''}`
    }
    const asked = id ? methods.get(id) : undefined
    return `${f.dir} ${'error' in m ? 'error' : 'result'}${asked ? `:${asked}` : ''}`
  }
  const type = str(m.type)
  if (type === 'control_request') return `${f.dir} control_request:${isObj(m.request) ? str(m.request.subtype) : ''}`
  if (type === 'control_response') return `${f.dir} control_response:${isObj(m.response) ? str(m.response.subtype) : ''}`
  if (type === 'stream_event' && isObj(m.event)) {
    const e = m.event
    const sub = isObj(e.delta) ? str(e.delta.type) : isObj(e.content_block) ? str(e.content_block.type) : ''
    return `${f.dir} stream_event:${str(e.type)}${sub ? `/${sub}` : ''}`
  }
  if ((type === 'assistant' || type === 'user') && isObj(m.message)) return `${f.dir} ${type}:${contentKinds(m.message.content)}`
  return `${f.dir} ${type}${typeof m.subtype === 'string' ? `:${m.subtype}` : ''}`
}

const dataKey = (k: string) =>
  k.length > 40 || /^\d+$/.test(k) || /[/\\.:\s@]/.test(k) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(k) || /^[a-z]+_[A-Za-z0-9]{16,}$/.test(k) || /-\d/.test(k)


const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)

function walk(v: unknown, at: string, visit: (path: string, value: unknown) => void, depth = 0, filled?: (path: string) => void): void {
  if (depth > 8) return
  if (Array.isArray(v)) {
    if (v.length) filled?.(`${at}[]`)
    for (const x of v) walk(x, `${at}[]`, visit, depth + 1, filled)
    return
  }
  if (!isObj(v)) return
  for (const [k, x] of Object.entries(v)) {
    const path = `${at ? `${at}.` : ''}${dataKey(k) ? '*' : k}`
    visit(path, x)
    walk(x, path, visit, depth + 1, filled)
  }
}

export function fieldPaths(v: unknown): Set<string> {
  const out = new Set<string>()
  walk(v, '', (p) => out.add(p))
  return out
}

export type KindShape = { frames: number; fields: Map<string, number>; types: Map<string, Set<string>>; values: Map<string, Set<string>>; filled: Set<string> }

export type Shape = { kinds: Map<string, KindShape>; turns: string[][] }

const TURN_START = ['out user:*', 'out turn/start']

export function shapeOf(frames: readonly Frame[], rules: Rules = NO_RULES): Shape {
  const methods = new Map<string, string>()
  const kinds = new Map<string, KindShape>()
  const turns: string[][] = [[]]
  for (const f of frames) {
    const kind = frameKind(f, methods)
    if (TURN_START.some((k) => kindMatches(kind, k))) turns.push([])
    turns.at(-1)!.push(kind)
    const k = kinds.get(kind) ?? { frames: 0, fields: new Map<string, number>(), types: new Map<string, Set<string>>(), values: new Map<string, Set<string>>(), filled: new Set<string>() }
    k.frames++
    const enums = new Set(ruleFor(rules.enums, kind))
    const held = new Set<string>()
    walk(f.msg, '', (p, v) => {
      held.add(p)
      k.types.set(p, (k.types.get(p) ?? new Set()).add(typeOf(v)))
      if (enums.has(p) && (v === null || typeof v !== 'object')) k.values.set(p, (k.values.get(p) ?? new Set()).add(String(v)))
    }, 0, (p) => k.filled.add(p))
    for (const p of held) k.fields.set(p, (k.fields.get(p) ?? 0) + 1)
    kinds.set(kind, k)
  }
  return { kinds, turns }
}

export type ShapeDiff = {
  gone: string[]
  added: string[]
  fields: { kind: string; gone: string[]; added: string[] }[]
  read: { kind: string; fields: string[] }[]
  types: { kind: string; field: string; before: string[]; now: string[] }[]
  values: { kind: string; field: string; added: string[] }[]
  order: { turn: number; before: string[]; now: string[] }[]
}

function onceIn(turn: readonly string[], unordered: readonly string[]): string[] {
  const count = new Map<string, number>()
  for (const k of turn) count.set(k, (count.get(k) ?? 0) + 1)
  return turn.filter((k) => count.get(k) === 1 && !unordered.some((u) => kindMatches(k, u)))
}

export function diffShapes(
  before: Shape,
  now: Shape,
  o: { rules?: Rules; unread?: ReadonlySet<string>; known?: ReadonlySet<string>; scenario?: string } = {},
): ShapeDiff {
  const rules = o.rules ?? NO_RULES
  const unread = o.unread ?? new Set<string>()
  const known = o.known ?? new Set(before.kinds.keys())
  const optional = (kind: string) => Object.entries(rules.optional).some(([k, except]) => kindMatches(kind, k) && !(o.scenario && except.includes(o.scenario)))
  const gone = [...before.kinds.keys()].filter((k) => !now.kinds.has(k) && k !== 'exit' && !unread.has(k) && !optional(k)).sort()
  const added = [...now.kinds.keys()].filter((k) => !before.kinds.has(k) && !known.has(k) && k !== 'exit').sort()
  const both = [...before.kinds.keys()].filter((k) => now.kinds.has(k)).sort()
  const fields: ShapeDiff['fields'] = []
  const read: ShapeDiff['read'] = []
  const types: ShapeDiff['types'] = []
  const values: ShapeDiff['values'] = []
  for (const kind of both) {
    const b = before.kinds.get(kind)!
    const n = now.kinds.get(kind)!
    const missing = (p: string) => !n.fields.has(p) && (!p.includes('[]') || n.filled.has(p.slice(0, p.lastIndexOf('[]') + 2)))
    const stateful = rules.stateful.some((s) => kindMatches(kind, s))
    const lost = stateful ? [] : [...b.fields].filter(([p, count]) => count === b.frames && missing(p)).map(([p]) => p).sort()
    const fresh = [...n.fields.keys()].filter((p) => !b.fields.has(p)).sort()
    if (lost.length || fresh.length) fields.push({ kind, gone: lost, added: fresh })
    const unseen = [...new Set(ruleFor(rules.read, kind))].filter((p) => b.fields.has(p) && missing(p) && !lost.includes(p)).sort()
    if (unseen.length) read.push({ kind, fields: unseen })
    for (const [field, t] of [...n.types].sort(([x], [y]) => x.localeCompare(y))) {
      const was = b.types.get(field)
      if (was && [...was].some((x) => x !== 'null') && [...t].some((x) => x !== 'null' && !was.has(x))) types.push({ kind, field, before: [...was].sort(), now: [...t].sort() })
    }
    for (const field of [...new Set(ruleFor(rules.enums, kind))].sort()) {
      const was = b.values.get(field) ?? new Set<string>()
      const more = [...(n.values.get(field) ?? [])].filter((v) => !was.has(v)).sort()
      if (more.length) values.push({ kind, field, added: more })
    }
  }
  const order: ShapeDiff['order'] = []
  for (let i = 0; i < Math.min(before.turns.length, now.turns.length); i++) {
    const a = onceIn(before.turns[i]!, rules.unordered)
    const c = onceIn(now.turns[i]!, rules.unordered)
    const x = a.filter((k) => c.includes(k))
    const y = c.filter((k) => a.includes(k))
    if (x.join('\n') !== y.join('\n')) order.push({ turn: i, before: x, now: y })
  }
  return { gone, added, fields, read, types, values, order }
}

export const differs = (d: ShapeDiff) =>
  d.gone.length > 0 || d.added.length > 0 || d.fields.some((f) => f.gone.length > 0) || d.read.length > 0 || d.types.length > 0 || d.values.length > 0 || d.order.length > 0

export function compareVersions(earlier: ReadonlyMap<string, Shape>, now: ReadonlyMap<string, Shape>, o: { rules?: Rules; unread?: ReadonlySet<string> } = {}): Map<string, ShapeDiff> {
  const known = new Set([...earlier.values()].flatMap((s) => [...s.kinds.keys()]))
  return new Map([...now].map(([n, shape]) => [n, diffShapes(earlier.get(n) ?? { kinds: new Map(), turns: [] }, shape, { ...o, known, scenario: n })]))
}

export function describeDiff(d: ShapeDiff): string[] {
  return [
    ...(d.gone.length ? [`kinds of frame gone: ${d.gone.join(', ')}`] : []),
    ...(d.added.length ? [`new kinds of frame: ${d.added.join(', ')}`] : []),
    ...d.fields.filter((f) => f.gone.length).map((f) => `${f.kind}: fields every frame had, gone: ${f.gone.join(', ')}`),
    ...d.read.map((r) => `${r.kind}: fields the adapter reads, gone: ${r.fields.join(', ')}`),
    ...d.types.map((t) => `${t.kind}: ${t.field} was ${t.before.join(' | ')}, now ${t.now.join(' | ')}`),
    ...d.values.map((v) => `${v.kind}: ${v.field} has new values: ${v.added.join(', ')}`),
    ...d.order.map((o) => `turn ${o.turn}: the order was ${o.before.join(' > ')}, now ${o.now.join(' > ')}`),
  ]
}

export function toRerecord(diffs: ReadonlyMap<string, ShapeDiff>, earlier: ReadonlyMap<string, Shape>): string[] {
  const names = new Set<string>()
  const changed = new Set<string>()
  for (const [name, d] of diffs) {
    if (!differs(d)) continue
    names.add(name)
    for (const k of [...d.gone, ...d.fields.filter((f) => f.gone.length).map((f) => f.kind), ...d.read.map((r) => r.kind), ...d.types.map((t) => t.kind)]) changed.add(k)
  }
  for (const [name, shape] of earlier) if ([...shape.kinds.keys()].some((k) => changed.has(k))) names.add(name)
  return [...names].sort()
}

export function costOf(frames: readonly Frame[]): number | null {
  let total = 0
  let process = 0
  let seen = false
  for (const f of frames) {
    if (f.dir === 'exit') {
      total += process
      process = 0
      continue
    }
    const m = f.msg
    if (isObj(m) && m.type === 'result' && typeof m.total_cost_usd === 'number') {
      process = Math.max(process, m.total_cost_usd)
      seen = true
    }
  }
  return seen ? total + process : null
}

export function readFrames(file: string): Frame[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Frame & { header?: unknown })
    .filter((l) => !('header' in l))
}

const versionOf = (name: string, prefix: string) => name.slice(prefix.length)
const semver = (v: string) => v.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x))
const byVersion = (a: string, b: string) => {
  const x = semver(a)
  const y = semver(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i] ?? -1
    const q = y[i] ?? -1
    if (p !== q) return typeof p === 'number' && typeof q === 'number' ? q - p : String(q).localeCompare(String(p))
  }
  return 0
}

export function earlierVersion(versions: readonly string[], version: string, has: (v: string) => boolean): string | null {
  return [...versions].filter((v) => v !== version && byVersion(v, version) > 0 && has(v)).sort(byVersion)[0] ?? null
}

export function unreadKinds(tool: string, limitations: readonly { kind: string; name: string; treatment: string }[]): Set<string> {
  const dropped = limitations.filter((l) => l.kind === 'message' && l.treatment === 'dropped').map((l) => l.name)
  return new Set(dropped.map((n) => (tool === 'claude' ? `in ${n.replace('/', ':')}` : `in ${n}`)))
}

async function limitationsOf(tool: string) {
  if (tool === 'claude') return (await import('../packages/agent-host/src/adapters/claude/surface.js')).CLAUDE_LIMITATIONS
  return (await import('../packages/agent-host/src/adapters/codex/surface.js')).CODEX_LIMITATIONS
}

async function installedVersion(tool: string): Promise<string | null> {
  if (tool === 'claude') {
    const { ClaudeAdapter } = await import('../packages/agent-host/src/adapters/claude/index.js')
    return (await new ClaudeAdapter().installedVersion()) ?? null
  }
  const { CodexAdapter } = await import('../packages/agent-host/src/adapters/codex/index.js')
  const { runGit } = await import('../packages/agent-host/src/dev-services/git-exec.js')
  const v = await new CodexAdapter({ git: runGit }).installedVersion?.()
  return v ? v.replace(/^codex-cli /, '').split(/[-\s]/)[0]! : null
}


async function main(): Promise<number> {
  const args = process.argv.slice(2)
  const compareOnly = args.includes('--compare-only')
  const tool = args.find((a) => !a.startsWith('--'))
  if (!tool || !CANARY[tool]) {
    console.error('usage: pnpm frames:canary <claude | codex> [--compare-only]')
    return 2
  }
  const { dir, prefix } = FOLDERS[tool]!
  const names = CANARY[tool]!
  const rules = RULES[tool] ?? NO_RULES
  const version = await installedVersion(tool)
  if (!version) {
    console.error(`[canary] no installed ${tool} found (the host's own lookup)`)
    return 2
  }
  const folder = (v: string) => join(dir, `${prefix}${v}`)
  const file = (v: string, name: string) => join(folder(v), `${name}.jsonl`)
  const versions = existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith(prefix)).map((n) => versionOf(n, prefix)) : []
  const before = earlierVersion(versions, version, (v) => names.every((n) => existsSync(file(v, n))))
  if (!before) {
    console.error(`[canary] no ${tool} version before ${version} has every canary scenario (${names.join(', ')}): nothing to compare with; record them all`)
    return 2
  }
  console.log(`[canary] ${tool} ${version} installed; compared with ${before}, the newest recorded before it`)

  const missing = names.filter((n) => !existsSync(file(version, n)))
  let cost: number | null = null
  if (missing.length && compareOnly) {
    console.error(`[canary] ${version} has no recording of ${missing.join(', ')}, and --compare-only records nothing`)
    return 2
  }
  if (missing.length) {
    console.log(`[canary] recording ${missing.join(', ')} on ${version} (model calls on the cheapest model)`)
    const r = spawnSync(process.execPath, ['--import', 'tsx', join(ROOT, 'scripts/frames-record.mts'), tool, ...missing], { cwd: ROOT, stdio: 'inherit' })
    const made = missing.filter((n) => existsSync(file(version, n)))
    if (r.status !== 0 || made.length < missing.length) {
      console.error(`[canary] the recording did not finish (exit ${r.status}); recorded: ${made.join(', ') || 'none'}`)
      return 2
    }
    const costs = made.map((n) => costOf(readFrames(file(version, n))))
    cost = costs.every((c) => c === null) ? null : costs.reduce<number>((s, c) => s + (c ?? 0), 0)
  }

  const earlier = new Map<string, Shape>()
  for (const n of readdirSync(folder(before)).filter((n) => n.endsWith('.jsonl'))) earlier.set(n.replace(/\.jsonl$/, ''), shapeOf(readFrames(join(folder(before), n)), rules))
  const now = new Map(names.map((n) => [n, shapeOf(readFrames(file(version, n)), rules)]))
  const diffs = compareVersions(earlier, now, { rules, unread: unreadKinds(tool, await limitationsOf(tool)) })

  for (const [n, d] of diffs) {
    const lines = describeDiff(d)
    console.log(`  ${n}: ${lines.length ? '' : 'the same'}${lines.map((l) => `\n    ${l}`).join('')}`)
    const news = d.fields.filter((f) => f.added.length)
    if (news.length) console.log(`    new fields (no reason to re-record alone): ${news.map((f) => `${f.kind}: ${f.added.join(', ')}`).join('; ')}`)
  }
  if (cost !== null) console.log(`[canary] this run's recordings cost $${cost.toFixed(4)} (the tool's own count)`)
  const again = toRerecord(diffs, earlier)
  if (!again.length) {
    console.log(`[canary] no difference: ${before}'s recordings still hold for ${version}`)
    return 0
  }
  console.log(`[canary] re-record on ${version}: ${again.join(' ')}`)
  console.log(`  pnpm exec tsx scripts/frames-record.mts ${tool} ${again.join(' ')}`)
  return 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(await main())
