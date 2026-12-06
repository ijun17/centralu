import { isRecord } from '@cc/protocol'
import type { AppToolResult } from '../adapters/contract.js'
import type { AppCallOutcome } from '../apps/external/runtime.js'

/*
 * What an agent receives from an app call, for a session's apps here (session-apps.ts) and on a linked host
 * (linked-session-apps.ts), which share it without importing each other.
 */

/** An app call's refusals and run answers an agent reads, which the MCP module words (`APP_CALL_TEXTS`, tools/app-call-texts.ts) */
export type AppCallTexts = {
  appNotHere(app: string): string
  appNoTool(app: string, tool: string, tools: readonly string[]): string
  appWrongArgs(tool: string, issues: string, schema: unknown): string
  appCallDenied: string
  /** The card for an app call not answered within `seconds`, so withdrawn */
  appCardLate(seconds: number): string
  appCardWithdrawn: string
  /** A hop for a linked host's session whose host does not answer the ask (an older build) */
  appLinkedCannotAsk: string
  runNeedsId: string
  /** `seconds`: unknown for a run on a linked host */
  runRunning(runId: string, seconds?: number): string
  runFinished(runId: string, status: string, durationMs?: number): string
  runUnknown(runId: string): string
  /** A run whose result is no longer kept: its status from the app's run log */
  runLogged(runId: string, status: string, error: string | null): string
  /** An app call that ended with no result of the app's: cancelled, refused or failed */
  appCallEnded(status: string, error: string | null): string
}

/** A runtime outcome → the tool result an agent receives */
export function toResult(o: AppCallOutcome, texts: Pick<AppCallTexts, 'appCallEnded'>): AppToolResult {
  if (o.result) {
    return {
      content: o.result.content,
      isError: o.status !== 'ok',
      ...(isRecord(o.result.structuredContent) ? { structuredContent: o.result.structuredContent } : {}),
    }
  }
  return failure(texts.appCallEnded(o.status, o.error))
}

/** A refusal or failure, said to the agent */
export function failure(text: string): AppToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}
