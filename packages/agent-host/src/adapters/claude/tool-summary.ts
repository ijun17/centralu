import { launchesSubagent, mcpNameParts, type ToolSummary } from '@cc/protocol'
import { centraluRow } from '../tool-titles.js'
import { asObj } from '../../kernel/json-value.js'
import { str, type Json } from './json.js'

const FILE_EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit'])

const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])

export function toolSummary(name: string, input: Json): ToolSummary {
  const mcp = mcpNameParts(name)
  const own = mcp && centraluRow({ ...mcp, args: input })
  if (own) {
    const tool = `mcp__${own.server}__${own.tool}`
    return { tool, title: own.title ?? tool, paths: [], centralu: own.centralu }
  }
  const paths: string[] = []
  let title = name
  if (SHELL_TOOLS.has(name)) title = str(input.command, name)
  else if (FILE_EDIT_TOOLS.has(name) || name === 'Read') {
    const p = str(input.file_path ?? input.notebook_path)
    if (p) paths.push(p)
    title = `${name}: ${p || '?'}`
  } else if (name === 'Grep' || name === 'Glob') title = `${name}: ${str(input.pattern)}`
  else if (launchesSubagent(name)) title = str(input.description, name)
  return { tool: name, title, paths }
}

export function editedPaths(s: ToolSummary): string[] {
  return FILE_EDIT_TOOLS.has(s.tool) ? s.paths : []
}

export function agentStats(toolUses: unknown, durationMs: unknown, status?: string): string {
  const parts: string[] = []
  if (status && status !== 'completed') parts.push(status)
  if (typeof toolUses === 'number') parts.push(`${toolUses} tool use${toolUses === 1 ? '' : 's'}`)
  if (typeof durationMs === 'number') {
    const s = Math.round(durationMs / 1000)
    parts.push(s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`)
  }
  return parts.join(' · ')
}

export function agentReport(report: string, stats: string): string {
  return stats ? `${stats}\n\n${report}` : report
}

export function resultOutput(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content)
  return content
    .filter((b: unknown) => b !== null && b !== undefined)
    .filter((b: unknown) => str(asObj(b).type) !== 'image' && str(asObj(asObj(b).source).type) !== 'base64')
    .map((b: unknown) => (str(asObj(b).type) === 'text' ? str(asObj(b).text) : JSON.stringify(b)))
    .join('\n')
}
