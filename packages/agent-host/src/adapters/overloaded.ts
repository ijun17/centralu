import { z } from 'zod'

export const SERVER_OVERLOADED = 'server_overloaded'

export const RATE_LIMITED = 'rate_limited'

const RETRY_LATER_REASONS = [SERVER_OVERLOADED, RATE_LIMITED] as const
export type RetryLaterReason = (typeof RETRY_LATER_REASONS)[number]

const RetryLater = z.object({ reason: z.enum(RETRY_LATER_REASONS) })
export const retryLaterOf = (data: unknown): RetryLaterReason | null => RetryLater.safeParse(data).data?.reason ?? null

export function retryLaterReason(errorInfo: unknown): RetryLaterReason | null {
  if (errorInfo === 'serverOverloaded') return SERVER_OVERLOADED
  if (errorInfo === null || typeof errorInfo !== 'object') return null
  if ('serverOverloaded' in errorInfo) return SERVER_OVERLOADED
  const failed = (errorInfo as { responseTooManyFailedAttempts?: { httpStatusCode?: unknown } }).responseTooManyFailedAttempts
  return failed?.httpStatusCode === 429 ? RATE_LIMITED : null
}
