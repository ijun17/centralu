import { NO_EXTERNAL_APPS, requireService } from '../../kernel/rpc-error.js'
import { resultText, type ExternalApps } from '../runtime/runtime.js'
import type { InlineViews } from './inline-views.js'

type Invoke = { appId: string; name: string; args: Record<string, unknown>; projectId?: string | null; instanceId?: string }

export async function invokeFromView({ appId, name, args, projectId, instanceId }: Invoke, inlineViews: InlineViews | undefined, externalApps: ExternalApps | undefined) {
  const inSession = instanceId ? (inlineViews?.owner(instanceId)?.sessionId ?? null) : null
  const caller = { kind: 'view' as const, ...(instanceId ? { instanceId } : {}), ...(inSession ? { sessionId: inSession } : {}) }
  const out = await requireService(externalApps, NO_EXTERNAL_APPS).call({ appId, projectId: projectId ?? null }, name, args, caller)
  return {
    text: out.result ? resultText(out.result) : (out.error ?? ''),
    isError: out.status !== 'ok',
    status: out.status,
    runId: out.runId,
    result: out.result ?? undefined,
  }
}
