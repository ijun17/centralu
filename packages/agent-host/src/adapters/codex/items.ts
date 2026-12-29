import { asObj, jsonObject, str } from '../../kernel/json-value.js'
import { fileChangeTool, type FileChange } from '../file-changes.js'
import type { ToolSummary } from '@cc/protocol'
import { centraluRow, firstLine, type McpCall } from '../tool-titles.js'

export const CHILD_AGENT = 'Child agent'


export function resultSummary(item: Record<string, unknown>): string {
  const direct = str(item.aggregatedOutput) || str(item.output)
  if (direct) return direct

  const err = str(asObj(item.error).message)
  if (err) return err

  if (asObj(item.failure).type === 'usageLimitExceeded') return 'Image usage limit reached'

  const content = asObj(item.result).content
  if (Array.isArray(content)) {
    const text = content
      .map((c) => str(asObj(c).text))
      .filter(Boolean)
      .join('\n')
    if (text) return text
  }
  const structured = asObj(item.result).structuredContent
  if (structured && typeof structured === 'object') {
    try {
      return JSON.stringify(structured)
    } catch {
      return ''
    }
  }
  return ''
}

export function codexItemOk(item: Record<string, unknown>): boolean {
  const status = str(item.status)
  return status !== 'failed' && status !== 'declined' && status !== 'interrupted' && item.success !== false
}

const ITEM_OUTCOME = new Set([
  'id', 'type', 'status', 'aggregatedOutput', 'output', 'exitCode', 'processId',
  'result', 'error', 'contentItems', 'success', 'results', 'agentsStates', 'failure', 'savedPath',
])

const mcpArguments = (item: Record<string, unknown>): unknown => item.arguments ?? asObj(item.invocation).arguments

function mcpCallOf(item: Record<string, unknown>): McpCall {
  return { server: str(item.server), tool: str(item.tool) || str(asObj(item.invocation).tool), args: jsonObject(mcpArguments(item)) }
}

export function itemInput(item: Record<string, unknown>): Record<string, unknown> {
  if (str(item.type) === 'mcpToolCall') {
    const call = mcpCallOf(item)
    if (centraluRow(call)) return call.args
  }
  return Object.fromEntries(Object.entries(item).filter(([k, v]) => !ITEM_OUTCOME.has(k) && v !== null && v !== undefined))
}

export function itemSummary(item: Record<string, unknown>): ToolSummary {
  const type = str(item.type)
  if (type === 'commandExecution') {
    const cmd = str(item.command)
    return { tool: 'Bash', title: cmd, paths: [] }
  }
  if (type === 'fileChange') {
    const changes = fileChangesOf(item)
    const paths = changes.map((c) => c.path).filter(Boolean)
    return { tool: fileChangeTool(changes), title: paths.join(', ') || 'Edit files', paths }
  }
  if (type === 'mcpToolCall') {
    const call = mcpCallOf(item)
    const own = centraluRow(call)
    const { server, tool } = own ?? call
    const args = argsPreview(own ? own.args : mcpArguments(item))
    const name = [server, tool].filter(Boolean).join(': ') || str(item.title) || 'MCP tool'
    return {
      tool: tool || 'MCP',
      title: own?.title ?? (args ? `${name} ${args}` : name),
      paths: [],
      ...(own ? { centralu: own.centralu } : {}),
    }
  }
  if (type === 'webSearch') {
    return { tool: 'WebSearch', title: str(item.query), paths: [] }
  }
  if (type === 'collabAgentToolCall') {
    const tool = str(item.tool) || type
    return { tool, title: firstLine(str(item.prompt)) || tool, paths: [] }
  }
  if (type === 'subAgentActivity') {
    const path = str(item.agentPath)
    if (str(item.kind) === 'started') return { tool: 'spawnAgent', title: path || CHILD_AGENT, paths: [] }
    if (str(item.kind) === 'interacted') return { tool: 'sendMessage', title: path ? `Message to ${path}` : `Message to a ${CHILD_AGENT.toLowerCase()}`, paths: [] }
  }
  return { tool: type || 'tool', title: str(item.title) || type, paths: [] }
}

export function childEnded(item: Record<string, unknown>): boolean {
  return str(item.type) === 'subAgentActivity' && (str(item.kind) === 'completed' || str(item.kind) === 'interrupted')
}

function argsPreview(raw: unknown): string {
  let value: unknown = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return raw.slice(0, 80)
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ''
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length === 0) return ''
  const body = entries
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(', ')
  return `{${body.length > 80 ? `${body.slice(0, 79)}…` : body}}`
}

export function fileChangesOf(item: Record<string, unknown>): FileChange[] {
  const changes = Array.isArray(item.changes) ? item.changes : []
  return changes.map((c) => ({ path: str(asObj(c).path), diff: str(asObj(c).diff), ...changeKindOf(asObj(asObj(c).kind)) }))
}

export function changeKindOf(kind: Record<string, unknown>): Pick<FileChange, 'change' | 'movePath'> {
  const type = str(kind.type)
  if (type === 'add' || type === 'delete') return { change: type }
  if (type === 'update') return str(kind.move_path) ? { change: 'move', movePath: str(kind.move_path) } : { change: 'update' }
  return {}
}
