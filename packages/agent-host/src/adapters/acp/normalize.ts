import type { NormalizedEvent, RequestInput, TokenUsage, ToolSummary } from '@cc/protocol'
import { asObj, filled } from '../../kernel/json-value.js'
import { TouchedFiles } from '../file-changes.js'
import { inlineImageEvent, mcpImageEvents } from '../images.js'
import { planUpdate } from '../plan.js'
import { tokenCount } from '../token-usage.js'
import { toolResultEvent } from '../tool-result.js'
import { centraluRow, firstLine } from '../tool-titles.js'
import type { AcpToolShape, LimitSaid } from './profile.js'
import { blockText, ToolCallFields, type PromptResult, type SessionUpdate } from './wire.js'

const KIND_TOOL: Record<string, string> = {
  execute: 'Bash',
  edit: 'Edit',
  delete: 'Edit',
  move: 'Edit',
  read: 'Read',
  search: 'Grep',
  fetch: 'WebFetch',
  think: 'Think',
  agent: 'Agent',
}

const FILE_KINDS = new Set(['read', 'edit', 'delete', 'move'])
const NAMED_BY: Record<string, string> = { execute: 'command', search: 'pattern' }

export const isAcpToolKind = (kind: string): boolean => Object.hasOwn(KIND_TOOL, kind)

type OpenCall = { output: string }

const OPEN_TAG = '<think>'
const CLOSE_TAG = '</think>'

function heldTail(text: string): number {
  for (let n = Math.min(CLOSE_TAG.length - 1, text.length); n > 0; n--) if (CLOSE_TAG.startsWith(text.slice(text.length - n))) return n
  return 0
}

export class AcpNormalizer {
  private readonly open = new Map<string, OpenCall>()
  private readonly known = new Map<string, ToolCallFields>()
  private readonly touched: TouchedFiles
  private readonly compactions = new Map<string, string>()

  constructor(
    private readonly sessionId: string,
    private readonly shape?: Pick<AcpToolShape, 'mcpCallOf' | 'limitSaid'>,
  ) {
    this.touched = new TouchedFiles(sessionId)
  }

  update(u: SessionUpdate): NormalizedEvent[] {
    const events = this.translate(u, this.sessionId)
    const between = u.sessionUpdate === 'agent_message_chunk' || events.every((e) => e.type === 'session_title')
    return between ? events : [...this.releaseHeld(), ...events]
  }

  private translate(u: SessionUpdate, sessionId: string): NormalizedEvent[] {
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = blockText(u.content)
        if (u.content.type === 'image' && u.content.data && u.content.mimeType) {
          return [inlineImageEvent(sessionId, u.content.mimeType, u.content.data)]
        }
        return this.messageText(u.messageId, text)
      }
      case 'agent_thought_chunk': {
        const text = blockText(u.content)
        return text ? [{ type: 'reasoning_delta', sessionId, text }] : []
      }
      case 'tool_call':
      case 'tool_call_update':
        return this.toolCall(u)
      case 'plan':
        return [planUpdate(sessionId, u.entries, 'content')]
      case 'session_info_update':
        return u.title ? [{ type: 'session_title', sessionId, title: u.title, auto: true }] : []
      case 'compaction_summary_chunk':
        this.compactions.set(u.compactionId, (this.compactions.get(u.compactionId) ?? '') + blockText(u.content))
        return []
      case 'compaction_update':
        return this.compaction(u)
      case 'notice':
        return [{ type: 'notice', sessionId, level: u.severity === 'error' ? 'error' : u.severity === 'warning' ? 'warning' : 'info', text: [u.title, u.description].filter(Boolean).join('\n') }]
      default:
        return []
    }
  }

  private messageText(messageId: string | undefined, text: string): NormalizedEvent[] {
    const before = this.lastMessage === messageId ? [] : this.releaseHeld()
    const m = this.messages.get(messageId) ?? { held: '', settled: false, trim: false }
    this.messages.set(messageId, m)
    this.lastMessage = messageId
    if (!m.held && this.shape?.limitSaid?.(text)) {
      m.held = text
      return before
    }
    let out = m.held + text
    m.held = ''
    if (m.trim) {
      out = out.replace(/^\s+/, '')
      m.trim = out === ''
    }
    if (!m.settled) {
      const open = out.indexOf(OPEN_TAG)
      const close = out.indexOf(CLOSE_TAG)
      if (close !== -1 && (open === -1 || open > close)) {
        const after = out.slice(close + CLOSE_TAG.length).replace(/^\s+/, '')
        m.trim = after === ''
        out = out.slice(0, close) + after
        m.settled = true
      } else if (open !== -1) m.settled = true
      else {
        const keep = heldTail(out)
        m.held = out.slice(out.length - keep)
        out = out.slice(0, out.length - keep)
      }
    }
    return [...before, ...(out ? [{ type: 'message_delta' as const, sessionId: this.sessionId, role: 'assistant' as const, text: out, messageId }] : [])]
  }

  private releaseHeld(): NormalizedEvent[] {
    const m = this.lastMessage === null ? undefined : this.messages.get(this.lastMessage)
    if (!m?.held || this.lastMessage === null) return []
    const text = m.held
    m.held = ''
    return [{ type: 'message_delta', sessionId: this.sessionId, role: 'assistant', text, messageId: this.lastMessage }]
  }

  takeLimit(): LimitSaid | null {
    const m = this.lastMessage === null ? undefined : this.messages.get(this.lastMessage)
    const said = (m?.held && this.shape?.limitSaid?.(m.held)) || null
    if (m && said) m.held = ''
    return said
  }

  private readonly messages = new Map<string | undefined, { held: string; settled: boolean; trim: boolean }>()
  private lastMessage: string | null | undefined = null

  private readonly refused = new Set<string>()
  private readonly ended = new Set<string>()

  call(u: ToolCallFields): ToolCallFields {
    return ToolCallFields.parse({ ...this.known.get(u.toolCallId), ...definedFields(u) })
  }

  refuse(callId: string): void {
    this.refused.add(callId)
  }

  private toolCall(u: ToolCallFields): NormalizedEvent[] {
    const id = u.toolCallId
    if (this.ended.has(id)) return []
    const opened = this.known.has(id) || u.sessionUpdate === 'tool_call'
    const seen = this.call(u)
    if (opened) this.known.set(id, seen)
    const events: NormalizedEvent[] = []
    let call = this.open.get(id)
    if (!call && opened) {
      const ready = hasInput(seen.rawInput) || (seen.status !== undefined && seen.status !== 'pending')
      if (!ready) return []
      call = { output: '' }
      this.open.set(id, call)
      const mcp = this.shape?.mcpCallOf?.(seen)
      const own = mcp && centraluRow(mcp)
      const input = own ? mcp.args : seen.rawInput
      const summary = own ? { tool: own.tool, title: own.title ?? own.tool, paths: [], centralu: own.centralu } : summaryOf(seen)
      events.push({ type: 'tool_call', sessionId: this.sessionId, callId: id, summary, ...(input === undefined ? {} : { input }) })
      if (seen.kind === 'edit' || seen.kind === 'delete' || seen.kind === 'move') {
        const paths = pathsOf(seen)
        this.touched.call(id, paths)
      }
    }
    const output = outputOf(u)
    if (call && output !== null && output.startsWith(call.output) && output.length > call.output.length && u.status !== 'completed' && u.status !== 'failed') {
      events.push({ type: 'tool_output_delta', sessionId: this.sessionId, callId: id, text: output.slice(call.output.length) })
      call.output = output
    }
    if (u.status === 'completed' || u.status === 'failed') {
      this.open.delete(id)
      this.ended.add(id)
      this.known.set(id, { ...seen, content: undefined, rawOutput: undefined, locations: pathsOf(seen).map((path) => ({ path })) })
      const refused = this.refused.delete(id)
      const ok = u.status === 'completed' && !refused && rawOutputOk(seen.rawOutput)
      const text = output ?? rawOutputText(seen.rawOutput) ?? call?.output
      events.push(
        toolResultEvent(this.sessionId, id, ok, text || (refused ? 'Not run: the request was refused.' : '')),
        ...mcpImageEvents(this.sessionId, u.content?.map((c) => c.content)),
        ...this.touched.result(id, ok),
      )
    }
    return events
  }

  endTurn(): NormalizedEvent[] {
    const events = this.releaseHeld()
    this.open.clear()
    this.known.clear()
    this.refused.clear()
    this.ended.clear()
    this.messages.clear()
    return events
  }

  private compaction(u: Extract<SessionUpdate, { sessionUpdate: 'compaction_update' }>): NormalizedEvent[] {
    if (u.status === 'in_progress') return [{ type: 'activity', sessionId: this.sessionId, activity: 'compacting' }]
    const summary = u.summary?.map(blockText).join('') || this.compactions.get(u.compactionId) || ''
    this.compactions.delete(u.compactionId)
    const done: NormalizedEvent = { type: 'activity', sessionId: this.sessionId, activity: null }
    if (u.status === 'completed') return [done, { type: 'compaction', sessionId: this.sessionId, id: u.compactionId || undefined, failed: false, ...(summary ? { reason: firstLine(summary, 300) } : {}) }]
    if (u.status === 'failed') return [done, { type: 'compaction', sessionId: this.sessionId, id: u.compactionId || undefined, failed: true, ...(u.error ? { reason: u.error } : {}) }]
    return [done]
  }
}

export function tokenUsage(result: PromptResult): TokenUsage | null {
  const u = result.usage
  if (!u || (u.inputTokens === undefined && u.outputTokens === undefined)) return null
  return {
    inputTokens: tokenCount(u.inputTokens),
    outputTokens: tokenCount(u.outputTokens) + tokenCount(u.thoughtTokens),
    cacheReadTokens: tokenCount(u.cachedReadTokens),
    cacheCreationTokens: tokenCount(u.cachedWriteTokens),
  }
}

export function requestInput(result: PromptResult): RequestInput | null {
  const u = result.usage
  const inputTokens = tokenCount(u?.inputTokens)
  const cacheReadTokens = tokenCount(u?.cachedReadTokens)
  if (!u || inputTokens + cacheReadTokens <= 0) return null
  return {
    inputTokens,
    cacheReadTokens,
    ...(u.cachedWriteTokens !== undefined ? { cacheCreationTokens: tokenCount(u.cachedWriteTokens) } : {}),
    ...(u.outputTokens !== undefined ? { outputTokens: tokenCount(u.outputTokens) + tokenCount(u.thoughtTokens) } : {}),
  }
}

function definedFields(u: ToolCallFields): Partial<ToolCallFields> {
  return Object.fromEntries(Object.entries(u).filter(([k, v]) => v !== undefined && k !== 'sessionUpdate'))
}

function hasInput(v: unknown): boolean {
  return typeof v === 'object' && v !== null && Object.keys(v).some((k) => k !== 'cwd')
}

export function pathsOf(u: ToolCallFields): string[] {
  const fromDiffs = (u.content ?? []).flatMap((c) => (c.type === 'diff' && c.path ? [c.path] : []))
  return [...new Set([...(u.locations ?? []).map((l) => l.path), ...fromDiffs])]
}

function summaryOf(u: ToolCallFields): ToolSummary {
  const tool = (u.kind && KIND_TOOL[u.kind]) || u.title || 'tool'
  const paths = pathsOf(u)
  const files = u.kind && FILE_KINDS.has(u.kind) ? paths.join(', ') : ''
  const named = filled(asObj(u.rawInput)[NAMED_BY[u.kind ?? ''] ?? ''])
  return { tool, title: files || firstLine(named || u.title || tool), paths }
}

function outputOf(u: ToolCallFields): string | null {
  if (!u.content?.some((c) => c.content?.type !== 'image')) return null
  return u.content
    .map((c) => (c.type === 'content' ? blockText(c.content) : c.type === 'diff' ? `${c.path ?? ''}\n${c.newText ?? ''}` : ''))
    .join('')
}

function rawOutputText(raw: unknown): string | null {
  if (typeof raw === 'string') return raw
  const o = asObj(raw)
  if (typeof o.output === 'string') return o.output
  if (typeof o.error === 'string') return o.error
  return null
}

function rawOutputOk(raw: unknown): boolean {
  const o = asObj(raw)
  if (typeof o.exitCode === 'number' && o.exitCode !== 0) return false
  return o.success !== false
}
