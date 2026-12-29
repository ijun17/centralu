import { notSignedIn } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import { AUTH_REQUIRED, RpcError } from './connection.js'
import type { TurnEnding } from '../core/seam.js'
import type { AcpToolShape, Refusal } from './profile.js'

type FailureWords = { label: string; login: string; shape?: Pick<AcpToolShape, 'signedOut'> }

export function acpSignedOut(deps: FailureWords): Error {
  return deps.shape?.signedOut?.() ?? rpcError(notSignedIn({ label: deps.label, login: deps.login }), 'not_logged_in')
}

export function acpFailure(err: unknown, deps: FailureWords): Error {
  if (err instanceof RpcError && err.code === AUTH_REQUIRED) return acpSignedOut(deps)
  if (err instanceof RpcError) return rpcError(`${deps.label}: ${err.message}`, 'internal')
  return err instanceof Error ? err : new Error(String(err))
}

export function refusedEnding({ words, limit, resetLater }: Refusal, stopAsked: boolean): TurnEnding {
  const error = { code: 'internal' as const, message: words, retryable: false }
  if (stopAsked) return { how: 'failed', error, inputError: new Error(words) }
  return { how: 'failed', error: { ...error, data: limit }, inputError: new Error(words), ...(resetLater ? { resetLater: resetLater() } : {}) }
}

export function limitEnding(label: string, what: string): TurnEnding {
  return { how: 'failed', error: { code: 'internal', message: `${label} stopped: ${what}.`, retryable: true }, inputError: null }
}
