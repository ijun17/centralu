import { asObj, str } from '../../kernel/json-value.js'
import { pathsOf } from './normalize.js'
import type { PermissionOption, PermissionOutcome, ToolCallFields } from './wire.js'

export const optionLabel = (o: PermissionOption): string => o.name || o.optionId

export function firstContentText(call: ToolCallFields): string {
  for (const c of call.content ?? []) if (c.type === 'content' && c.content?.type === 'text' && c.content.text) return c.content.text
  return ''
}

export function optionOf(options: readonly PermissionOption[], kind: string): PermissionOption | undefined {
  return options.find((o) => o.kind === kind)
}

export function selected(option: PermissionOption): PermissionOutcome {
  return { outcome: { outcome: 'selected', optionId: option.optionId } }
}

export function editPaths(call: ToolCallFields): string[] {
  const input = asObj(call.rawInput)
  return [...new Set([...pathsOf(call), ...[str(input.filePath), str(input.path), str(input.file_path)].filter(Boolean)])]
}
