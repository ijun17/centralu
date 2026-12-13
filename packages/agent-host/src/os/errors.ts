import type { OsError } from './port.js'

export function errnoCode(e: unknown): string | undefined {
  return e instanceof Error && 'code' in e && typeof e.code === 'string' ? e.code : undefined
}

export function isMissing(e: unknown): boolean {
  const code = errnoCode(e)
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export function asOsError(e: unknown): OsError {
  const error = e instanceof Error ? e : new Error(String(e))
  return Object.assign(error, { code: errnoCode(error) ?? 'UNKNOWN' })
}

export function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e))
}

export function abortReason(signal: AbortSignal): Error {
  return asError(signal.reason ?? new Error('aborted'))
}
