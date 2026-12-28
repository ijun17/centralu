import type { ProtocolError } from '@cc/protocol'
import { asObj, str } from '../../kernel/json-value.js'
import { retryLaterReason } from '../overloaded.js'
import { saysPlanLimit, usageLimit, type UsageLimit } from '../usage-limit.js'

const MODEL_REJECTED = 'model_rejected'

export function modelRejection(message: string, errorInfo?: unknown): { model: string; reason: string } | null {
  const kind = errorInfoKind(errorInfo)
  if (kind !== undefined && kind !== 'badRequest' && kind !== 'modelNotFound' && kind !== 'other') return null
  const body = jsonBody(message)
  const error = asObj(body.error)
  const reason = (str(error.message) || message)
    .split('\n')
    .filter((line) => line.trim() !== 'invalid_request_error')
    .join('\n')
  if (kind !== 'badRequest' && kind !== 'modelNotFound') {
    if (body.status !== undefined && body.status !== 400) return null
    if (str(error.type) !== 'invalid_request_error' && !/invalid_request_error/.test(message)) return null
  }
  const model = refusedModelIn(reason)
  if (!model) return null
  return { model, reason }
}

const NAME = String.raw`['"\`]([^'"\`]+)['"\`]`
const NOT_SERVED = String.raw`(?:(?:is|was|are) (?:not supported|unsupported|not available|no longer (?:supported|available)|retired|deprecated)|does not exist|has been (?:retired|deprecated)|not found)`
const MODEL_FIRST = new RegExp(String.raw`\bthe ${NAME} model ${NOT_SERVED}`, 'i')
const NAME_AFTER_MODEL = new RegExp(String.raw`\bthe model ${NAME} ${NOT_SERVED}`, 'i')

function refusedModelIn(sentence: string): string | null {
  return (MODEL_FIRST.exec(sentence) ?? NAME_AFTER_MODEL.exec(sentence))?.[1] ?? null
}

export function turnError(message: string, errorInfo?: unknown): ProtocolError {
  if (errorInfo === 'unauthorized') return { code: 'not_logged_in', message, retryable: false }
  const rejected = modelRejection(message, errorInfo)
  if (!rejected) {
    const reason = retryLaterReason(errorInfo)
    const data = reason ? { reason } : limitOf(message, errorInfo)
    return { code: 'internal', message, retryable: true, ...(data ? { data } : {}) }
  }
  return {
    code: 'internal',
    message: `Codex refused the model ${rejected.model}: ${rejected.reason}`,
    retryable: false,
    data: { reason: MODEL_REJECTED, model: rejected.model },
  }
}

function limitOf(message: string, errorInfo: unknown): UsageLimit | null {
  const kind = errorInfoKind(errorInfo)
  if (kind?.endsWith('SpendLimitExceeded')) return { reason: 'usage_limit', credits: true }
  const planLimit = saysPlanLimit(message)
  return planLimit || kind === 'usageLimitExceeded' ? usageLimit(message, !planLimit) : null
}

const errorInfoKind = (errorInfo: unknown): string | undefined =>
  typeof errorInfo === 'string' ? errorInfo : errorInfo !== null && typeof errorInfo === 'object' ? Object.keys(errorInfo)[0] : undefined

function jsonBody(message: string): Record<string, unknown> {
  const start = message.indexOf('{')
  if (start < 0) return {}
  try {
    return asObj(JSON.parse(message.slice(start)))
  } catch {
    return {}
  }
}
