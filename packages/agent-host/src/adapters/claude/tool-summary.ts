import { launchesSubagent, mcpNameParts, type ApprovalDetail, type ToolSummary } from '@cc/protocol'
import { diffLines, fileEditDetail, type FileChange } from '../file-changes.js'
import { centraluMark, centraluRunCommand, isCentraluTool } from '../tool-titles.js'
import { asObj } from '../../kernel/json-value.js'
import { str, type Json } from './json.js'

const FILE_EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit'])

function commandRunOf(name: string, input: Json): { name: string; input: Json } | null {
  if (!isCentraluTool({ name }, 'centralu')) return null
  const run = centraluRunCommand(input)
  return run ? { name: name.slice(0, -'centralu'.length) + run.command, input: run.args } : null
}

const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])

export function toolSummary(name: string, input: Json): ToolSummary {
  const run = commandRunOf(name, input)
  if (run) return toolSummary(run.name, run.input)
  const paths: string[] = []
  let title = name
  if (SHELL_TOOLS.has(name)) title = str(input.command, name)
  else if (FILE_EDIT_TOOLS.has(name) || name === 'Read') {
    const p = str(input.file_path ?? input.notebook_path)
    if (p) paths.push(p)
    title = `${name}: ${p || '?'}`
  } else if (name === 'Grep' || name === 'Glob') title = `${name}: ${str(input.pattern)}`
  else if (launchesSubagent(name)) title = str(input.description, name)
  const parts = mcpNameParts(name)
  const mark = parts ? centraluMark(parts.server, parts.tool, input) : null
  return { tool: name, title: mark?.title ?? title, paths, ...(mark ? { centralu: mark.centralu } : {}) }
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

export function claudeFileChange(name: string, input: Json, isNew?: boolean): FileChange {
  const path = str(input.file_path ?? input.notebook_path)
  if (name === 'Edit') {
    const diff = [diffLines('-', str(input.old_string)), diffLines('+', str(input.new_string))].filter(Boolean).join('\n')
    return { path, diff: input.replace_all === true && diff ? `(every occurrence)\n${diff}` : diff }
  }
  if (name === 'Write') {
    const content = str(input.content)
    if (isNew === true) return { path, diff: diffLines('+', content), change: 'add' }
    const head = isNew === false ? '(replaces the whole file)' : '(writes the whole file)'
    return { path, diff: content ? `${head}\n${content.replace(/\n$/, '')}` : '' }
  }
  const mode = str(input.edit_mode)
  const diff = diffLines('+', str(input.new_source))
  return { path, diff: mode === 'delete' ? `(deletes cell ${str(input.cell_id) || '?'})` : mode === 'insert' ? `(inserts a cell)\n${diff}` : diff }
}

export function approvalDetail(name: string, input: Json, cwd: string, isNew?: boolean): ApprovalDetail {
  if (SHELL_TOOLS.has(name)) return { kind: 'command', command: str(input.command), cwd, ...(input.dangerouslyDisableSandbox === true ? { unsandboxed: true } : {}) }
  if (FILE_EDIT_TOOLS.has(name)) {
    const change = claudeFileChange(name, input, isNew)
    return fileEditDetail([change.diff ? change : { ...change, diff: JSON.stringify(input) }])
  }
  return { kind: 'other', raw: `${name} ${JSON.stringify(input).slice(0, 300)}` }
}
