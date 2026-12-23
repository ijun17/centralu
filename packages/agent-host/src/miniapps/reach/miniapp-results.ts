import { isRecord } from '@cc/protocol'
import type { AppToolResult } from '../../adapters/contract.js'
import type { MiniappCallOutcome } from '../runtime/runtime.js'

export type MiniappCallTexts = {
  appNotHere(app: string): string
  appNoTool(app: string, tool: string, tools: readonly string[]): string
  appWrongArgs(tool: string, issues: string, schema: unknown): string
  appCallDenied: string
  appCardLate(seconds: number): string
  appCardWithdrawn: string
  appLinkedCannotAsk: string
  runRunning(runId: string, seconds?: number): string
  runFinished(runId: string, status: string, durationMs?: number): string
  runLogged(runId: string, status: string, error: string | null): string
  appCallEnded(status: string, error: string | null): string
}

export function toResult(o: MiniappCallOutcome, texts: Pick<MiniappCallTexts, 'appCallEnded'>): AppToolResult {
  if (o.result) {
    return {
      content: o.result.content,
      isError: o.status !== 'ok',
      ...(isRecord(o.result.structuredContent) ? { structuredContent: o.result.structuredContent } : {}),
    }
  }
  return failure(texts.appCallEnded(o.status, o.error))
}

export function failure(text: string): AppToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}
