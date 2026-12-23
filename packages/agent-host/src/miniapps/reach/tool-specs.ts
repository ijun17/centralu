import { z } from 'zod'
import type { AppToolSpec } from '../../adapters/contract.js'
import { issuesText } from '../../kernel/tool-answers.js'
import type { LinkedTool } from '../linked/linked-miniapps.js'
import type { Miniapps } from '../runtime/runtime.js'

export type RuntimeTool = Awaited<ReturnType<Miniapps['tools']>>[number]

export function toSpec(t: RuntimeTool | LinkedTool): AppToolSpec {
  return {
    name: t.name,
    ...(t.title !== undefined ? { title: t.title } : {}),
    ...(t.description !== undefined ? { description: t.description } : {}),
    inputSchema: t.inputSchema,
    ...(t.annotations ? { annotations: t.annotations } : {}),
    ...('_meta' in t && t._meta ? { _meta: t._meta } : {}),
  }
}

export function schemaIssues(schema: Record<string, unknown>, args: Record<string, unknown>): string | null {
  let checked
  try {
    checked = z.fromJSONSchema(schema).safeParse(args, { reportInput: true })
  } catch {
    return null
  }
  return checked.success ? null : issuesText(checked.error)
}
