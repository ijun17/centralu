import { z } from 'zod'
import type { RpcResult } from '@cc/protocol'
import type { AppToolSpec } from '../../adapters/contract.js'
import { NO_EXTERNAL_APPS, requireService } from '../../kernel/rpc-error.js'
import { issuesText } from '../../kernel/tool-answers.js'
import type { LinkedTool } from '../linked/linked-miniapps.js'
import type { MiniappRef } from '../rules/ref.js'
import { resourceUriOf } from '../rules/visibility.js'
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

export async function pressableTools(ref: MiniappRef, { externalApps }: { externalApps?: Miniapps | undefined }): Promise<RpcResult<'miniapps.tools'>> {
  const rt = requireService(externalApps, NO_EXTERNAL_APPS)
  const shown = rt.knownTools(ref, 'app') ?? (await rt.tools(ref, 'app'))
  const forAgents = new Set(rt.knownTools(ref, 'model')?.map((t) => t.name))
  const pressable = shown.filter((t) => forAgents.has(t.name) && !t.inputSchema.required?.length && resourceUriOf(t).uri === null)
  return { tools: pressable.map((t) => ({ name: t.name, title: t.title ?? t.annotations?.title ?? null, description: t.description ?? null })) }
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
