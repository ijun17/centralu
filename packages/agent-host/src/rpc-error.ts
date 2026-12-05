import { errorMessage, type ProtocolErrorCode } from '@cc/protocol'
import type { z } from 'zod'
import { asObj } from './json-value.js'

/**
 * An error a call answers with (#850): the RPC door (transport/server.ts) sends `code`, `retryable` and `data` on as the
 * protocol's error; typed by the protocol's codes, so one the protocol lacks cannot be written
 */
export type RpcError = Error & { code: RpcErrorCode; retryable?: boolean; data?: unknown }

/**
 * Codes only the host's own callers read (approval and question answers and their tests); the door sends them as `internal`, so
 * they are named here, not added to the protocol
 */
type HostOnlyCode = 'approval_gone' | 'question_gone' | 'conversation_gone'

export type RpcErrorCode = ProtocolErrorCode | HostOnlyCode

export function rpcError(message: string, code: RpcErrorCode = 'internal', more?: { retryable?: boolean; data?: unknown }): RpcError {
  return Object.assign(new Error(message), { code, ...more })
}

const answeredByPeer = new WeakSet<object>()

/**
 * The error the other side of a link answered to one of this host's calls (transport/server.ts `answered`), marked to tell it
 * from a call that got no answer (connection gone, timeout)
 */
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

/** The word a refusal names its reason by (`data.reason`, protocol.md §5): here, or in a linked machine's answer; null for any other error */
export const refusedReason = (err: unknown): string | null => {
  const reason = asObj(asObj(err).data).reason
  return typeof reason === 'string' && /^[a-z_]{1,40}$/.test(reason) ? reason : null
}

/**
 * A refusal whose reason an agent's tool words (design §10): the window's sentence, with the fact (a reason word and its data) as
 * `data`, code `refused` (protocol.md §5)
 */
export function refusedWith<F extends { reason: string }>(sentence: string, fact: F): RpcError {
  return rpcError(sentence, 'refused', { data: fact })
}

/** What a call that threw says, besides the facts its owner names: no such session, a reason word this build lacks, or a cause */
export type OtherFailure = { reason: 'not_found' } | { reason: 'other'; word: string } | { reason: 'failed'; cause: string }

/** A thrown error as its fact: one `known` names, else what `OtherFailure` reads */
export function failureFactOf<F>(known: z.ZodType<F>, e: unknown): F | OtherFailure {
  const fact = known.safeParse(asObj(e).data)
  if (fact.success) return fact.data
  if (asObj(e).code === 'session_not_found') return { reason: 'not_found' }
  const word = refusedReason(e)
  return word ? { reason: 'other', word } : { reason: 'failed', cause: errorMessage(e) }
}
