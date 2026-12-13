import { asObj, finite } from '../../kernel/json-value.js'
import { type NormalizedEvent, type RequestInput } from '@cc/protocol'

function splitInput(input: number, cachedInput: number): { inputTokens: number; cacheReadTokens: number } {
  const cached = Math.max(0, Math.min(cachedInput, input))
  return { inputTokens: Math.max(0, input - cached), cacheReadTokens: cached }
}

export class CodexRequestInputs {
  private lastTotal: string | null = null

  take(params: unknown): RequestInput | undefined {
    const usage = asObj(asObj(params).tokenUsage)
    const total = asObj(usage.total)
    const at = [total.totalTokens, total.inputTokens, total.cachedInputTokens, total.outputTokens].map((v) => finite(v) ?? 0).join(',')
    if (at === this.lastTotal) return undefined
    this.lastTotal = at
    const last = asObj(usage.last)
    const input = finite(last.inputTokens) ?? 0
    if (input <= 0) return undefined
    const output = finite(last.outputTokens)
    return { ...splitInput(input, finite(last.cachedInputTokens) ?? 0), ...(output !== undefined ? { outputTokens: output } : {}) }
  }
}

export function tokenUsageEvents(sessionId: string, p: Record<string, unknown>): NormalizedEvent[] {
  const usage = asObj(asObj(p.tokenUsage).total)
  const lastTurn = asObj(asObj(p.tokenUsage).last)
  const input = finite(usage.inputTokens) ?? 0
  const output = finite(usage.outputTokens) ?? 0
  const cached = finite(usage.cachedInputTokens) ?? 0
  const usageObj = asObj(p.tokenUsage)
  const window =
    finite(usageObj.modelContextWindow) ?? finite(p.contextWindow) ?? finite(usageObj.contextWindow)
  const events: NormalizedEvent[] = [
    { type: 'usage_update', sessionId, tokens: { ...splitInput(input, cached), outputTokens: output, cacheCreationTokens: 0 } },
  ]
  const occupied = finite(lastTurn.totalTokens)
  if (window && occupied !== undefined && occupied <= window) {
    events.push({ type: 'context_update', sessionId, used: occupied, window, exactness: 'exact' })
  } else if (window && occupied !== undefined) {
    warnImpossibleContext(occupied, window)
  } else {
    warnMissingContextWindow(usageObj)
  }
  return events
}

let warnedContextWindow = false
function warnMissingContextWindow(usage: Record<string, unknown>): void {
  if (warnedContextWindow) return
  warnedContextWindow = true
  console.error(
    '[codex] token usage carried no context window — the context gauge will stay empty. ' +
      `Fields present: ${Object.keys(usage).join(', ') || '(none)'}`,
  )
}

let warnedImpossible = false
function warnImpossibleContext(used: number, window: number): void {
  if (warnedImpossible) return
  warnedImpossible = true
  console.error(
    `[codex] context reading exceeds the window (${used} of ${window}) — gauge left empty. ` +
      'A used-vs-window ratio above 1 means the wrong field was read, not a full context.',
  )
}

export function __resetWarningsForTest(): void {
  warnedContextWindow = false
  warnedImpossible = false
}
