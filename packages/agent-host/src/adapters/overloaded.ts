/**
 * A turn the provider ended because its servers were at capacity (#1693). Codex words it `error: { message: "Selected
 * model is at capacity. Please try a different model.", codex_error_info: "server_overloaded" }` on `task_complete`
 * (measured in three rollouts, 2026-10-28), and sends it as `TurnError.codexErrorInfo: "serverOverloaded"` over the
 * app-server. It is no usage limit and no refusal of the model: the same request is served a moment later, which is why the
 * host retries this one error and no other (`TurnContinue`).
 *
 * The marker `ProtocolError.data.reason` carries (`data` is free-form, so an older screen shows the error as any other).
 */
export const SERVER_OVERLOADED = 'server_overloaded'

/**
 * A turn Codex ended after its own retries were all answered HTTP 429 (#2543): a rate limit on requests, which clears in a minute or two, not
 * the account's usage limit (`usageLimitExceeded`, its own words and reset). Recorded on 0.172.0 against a model API answering 429
 * (`codex-0.172.0/rate-limited.jsonl`): "exceeded retry limit, last status: 429 Too Many Requests", `codexErrorInfo:
 * { responseTooManyFailedAttempts: { httpStatusCode: 429 } }`, the sentence of the turns that stayed dead (2026-11-23)
 */
export const RATE_LIMITED = 'rate_limited'

/** Codex's failed turns the host retries after a wait (`TurnContinue.hold`), by Codex's own kind (`TurnError.codexErrorInfo`: a bare string or an object keyed by the kind) */
export function retryLaterReason(errorInfo: unknown): typeof SERVER_OVERLOADED | typeof RATE_LIMITED | null {
  if (errorInfo === 'serverOverloaded') return SERVER_OVERLOADED
  if (errorInfo === null || typeof errorInfo !== 'object') return null
  if ('serverOverloaded' in errorInfo) return SERVER_OVERLOADED
  const failed = (errorInfo as { responseTooManyFailedAttempts?: { httpStatusCode?: unknown } }).responseTooManyFailedAttempts
  return failed?.httpStatusCode === 429 ? RATE_LIMITED : null
}
