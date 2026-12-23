import type { MiniappInfo } from '@cc/protocol'
import type { AppToolResult } from '../../adapters/contract.js'
import type { MiniappRef } from '../runtime/runtime.js'
import { onAnotherComputer } from '../rules/ref.js'
import type { LinkedMiniapps } from './linked-miniapps.js'
import { failure, toResult } from '../reach/miniapp-results.js'
import type { MiniappCallTexts } from '../reach/miniapp-results.js'
import { unknownRun } from '../reach/miniapp-call-bounds.js'

export type GivenMiniapp = { app: MiniappInfo; nameAs: MiniappRef; withheld?: string }

export function standIns(linked: LinkedMiniapps | undefined, session: { id: string; projectId: string | null }, given: readonly MiniappInfo[]): GivenMiniapp[] {
  const hub = linked?.givingHub(session.id)
  if (!linked || !hub) return given.map((app) => ({ app, nameAs: app }))
  const copy = (a: MiniappInfo) => isCopy(session, a)
  const there = (appId: string) => given.find((a) => onAnotherComputer(a) && a.appId === appId)
  const out: GivenMiniapp[] = []
  for (const a of given) {
    if (copy(a)) {
      const app = there(a.appId)
      out.push(app ? { app, nameAs: a } : { app: a, nameAs: a, withheld: linked.withheldWhy(hub, a.appId, session.id) })
    } else if (!onAnotherComputer(a) || !given.some((c) => copy(c) && c.appId === a.appId)) out.push({ app: a, nameAs: a })
  }
  return out
}

const isCopy = (session: { projectId: string | null }, a: Pick<MiniappInfo, 'projectId'>) => !onAnotherComputer(a) && a.projectId !== null && a.projectId === session.projectId

export function runsNotHere(linked: LinkedMiniapps | undefined, session: { id: string; projectId: string | null }, app: Pick<MiniappInfo, 'projectId'>): boolean {
  return isCopy(session, app) && !!linked?.givingHub(session.id)
}

export async function linkedRunStatus(linked: LinkedMiniapps, sessionId: string, ref: MiniappRef, runId: string, texts: Pick<MiniappCallTexts, 'appCallEnded' | 'runRunning' | 'runFinished'>): Promise<AppToolResult> {
  const o = await linked.runStatus(sessionId, ref, runId)
  if (o === 'running') {
    return { content: [{ type: 'text', text: texts.runRunning(runId) }], isError: false, structuredContent: { runId, status: 'running' } }
  }
  if ('notLookedUp' in o) return failure(o.notLookedUp)
  if (o.status === 'rejected' && !o.result) return failure(o.error ?? unknownRun(runId))
  const done = toResult(o, texts)
  return {
    content: [{ type: 'text', text: texts.runFinished(runId, o.status) }, ...done.content],
    isError: done.isError,
    structuredContent: { runId, status: o.status, ...(done.structuredContent ? { result: done.structuredContent } : {}) },
  }
}
