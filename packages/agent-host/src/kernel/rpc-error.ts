import { STARRED_REFUSAL, type ProtocolErrorCode } from '@cc/protocol'
import { asObj } from './json-value.js'

export type RpcError = Error & { code: RpcErrorCode; retryable?: boolean; data?: unknown }

type HostOnlyCode = 'approval_gone' | 'question_gone' | 'conversation_gone'

export type RpcErrorCode = ProtocolErrorCode | HostOnlyCode

export function rpcError(message: string, code: RpcErrorCode = 'internal', more?: { retryable?: boolean; data?: unknown }): RpcError {
  return Object.assign(new Error(message), { code, ...more })
}

const answeredByPeer = new WeakSet<object>()

export function peerAnswer(err: RpcError): RpcError {
  answeredByPeer.add(err)
  return err
}

export function isPeerAnswer(err: unknown): boolean {
  return typeof err === 'object' && err !== null && answeredByPeer.has(err)
}

export function sessionNotFound(sessionId: string): RpcError {
  return rpcError(`Session not found: ${sessionId}`, 'session_not_found')
}

export const reasonWord = (v: unknown): string | null => (typeof v === 'string' && /^[a-z_]{1,40}$/.test(v) ? v : null)

export const refusedReason = (err: unknown): string | null => reasonWord(asObj(asObj(err).data).reason)

export const isSignedOut = (err: unknown): boolean => asObj(err).code === 'not_logged_in'

export function refusedWith<F extends { reason: string }>(sentence: string, fact: F): RpcError {
  return rpcError(sentence, 'refused', { data: fact })
}

export class Starred extends Error {
  readonly code = 'refused' as const
  readonly data = { reason: 'starred' }
  constructor() {
    super(STARRED_REFUSAL)
  }
}

export const isStarred = (err: unknown): boolean => err instanceof Starred || refusedReason(err) === 'starred'

export const NO_EXTERNAL_APPS = 'External mini apps are unavailable'

export function requireService<T>(service: T | null | undefined, unavailable: string): T {
  if (service === undefined || service === null) throw rpcError(unavailable)
  return service
}
