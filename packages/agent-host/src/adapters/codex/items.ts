import { asObj, jsonObject, str } from '../../kernel/json-value.js'
import { fileChangeTool, type FileChange } from '../file-changes.js'
import type { ToolSummary } from '@cc/protocol'
import { centraluMark, centraluRunCommand, firstLine, isCentraluTool } from '../tool-titles.js'

export const CHILD_AGENT = 'Child agent'


export function resultSummary(item: Record<string, unknown>): string {
  const direct = str(item.aggregatedOutput) || str(item.output)
  if (direct) return direct

  const err = str(asObj(item.error).message)
  if (err) return err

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

export function itemInput(item: Record<string, unknown>): Record<string, unknown> {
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
    const tool = str(item.tool) || str(asObj(item.invocation).tool)
    const server = str(item.server)
    if (isCentraluTool({ server, tool }, 'centralu')) {
      const run = centraluRunCommand(jsonObject(item.arguments ?? asObj(item.invocation).arguments))
      if (run) {
        return itemSummary({ ...item, tool: run.command, arguments: run.args, invocation: { ...asObj(item.invocation), tool: run.command, arguments: run.args } })
      }
    }
    const args = argsPreview(item.arguments ?? asObj(item.invocation).arguments)
    const name = [server, tool].filter(Boolean).join(': ') || str(item.title) || 'MCP tool'
    const mark = tool ? centraluMark(server, tool, jsonObject(item.arguments ?? asObj(item.invocation).arguments)) : null
    return {
      tool: tool || 'MCP',
      title: mark?.title ?? (args ? `${name} ${args}` : name),
      paths: [],
      ...(mark ? { centralu: mark.centralu } : {}),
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
