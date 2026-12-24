import type { AppToolResult, AppToolSpec } from '../../adapters/contract.js'
import type { LinkedMiniapps } from '../linked/linked-miniapps.js'
import { linkedRunStatus } from '../linked/linked-session-miniapps.js'
import { onAnotherComputer } from '../rules/ref.js'
import type { Miniapps } from '../runtime/runtime.js'
import type { DetachedRun, DetachedRuns } from './detached-runs.js'
import { RUN_NEEDS_ID, RUN_STATUS_TOOL, unknownRun } from './miniapp-call-bounds.js'
import type { NamedMiniapp } from './miniapp-names.js'
import { failure, toResult, type MiniappCallTexts } from './miniapp-results.js'

export type RunStatusHub = {
  readonly rt: Pick<Miniapps, 'runs'>
  readonly opts: { texts: MiniappCallTexts; linked?: LinkedMiniapps }
  readonly detached: DetachedRuns
}

export function withRunStatus(tools: AppToolSpec[], spec: Omit<AppToolSpec, 'name'>): AppToolSpec[] {
  return [...tools.filter((t) => t.name !== RUN_STATUS_TOOL), { name: RUN_STATUS_TOOL, ...spec }]
}

export async function runStatusAnswer(hub: RunStatusHub, sessionId: string, hit: NamedMiniapp, args: Record<string, unknown>): Promise<AppToolResult> {
  const runId = typeof args.run_id === 'string' ? args.run_id.trim() : ''
  const texts = hub.opts.texts
  if (!runId) return failure(RUN_NEEDS_ID)
  const d = hub.detached.of(sessionId, runId)
  const linked = onAnotherComputer(hit.ref) ? hub.opts.linked : undefined
  if (linked && !(d && (!d.outcome || linked.knows(runId)))) return linkedRunStatus(linked, sessionId, hit.ref, runId, texts)
  if (d && d.sessionId === sessionId && d.server === hit.server) return detachedAnswer(d, runId, texts)
  const row = linked ? undefined : hub.rt.runs(hit.ref, 500).find((r) => r.id === runId && r.callerKind === 'session' && r.callerSessionId === sessionId)
  if (!row) return failure(unknownRun(runId))
  return {
    content: [{ type: 'text', text: texts.runLogged(runId, row.status, row.error ?? null) }],
    isError: row.status !== 'ok' && row.status !== 'running',
    structuredContent: { runId, status: row.status },
  }
}

function detachedAnswer(d: DetachedRun, runId: string, texts: MiniappCallTexts): AppToolResult {
  if (!d.outcome) {
    const seconds = Math.round((Date.now() - d.startedAt) / 1000)
    return {
      content: [{ type: 'text', text: texts.runRunning(runId, seconds) }],
      isError: false,
      structuredContent: { runId, status: 'running' },
    }
  }
  const o = d.outcome
  const done = toResult(o, texts)
  return {
    content: [{ type: 'text', text: texts.runFinished(runId, o.status, o.durationMs) }, ...done.content],
    isError: done.isError,
    structuredContent: { runId, status: o.status, ...(done.structuredContent ? { result: done.structuredContent } : {}) },
  }
}
