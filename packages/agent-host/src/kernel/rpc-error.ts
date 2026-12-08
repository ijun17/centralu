import { STARRED_REFUSAL, type ProtocolErrorCode } from '@cc/protocol'
import { asObj } from './json-value.js'

/**
 * An error a call answers with (#850): the RPC door (transport/server.ts) sends `code`, `retryable` and `data` on as the
 * protocol's error; typed by the protocol's codes, so one the protocol lacks cannot be written
 */
export type RpcError = Error & { code: RpcErrorCode; retryable?: boolean; data?: unknown }

/** Codes only the host's own callers read (approval and question answers); the door sends them as `internal` */
type HostOnlyCode = 'approval_gone' | 'question_gone' | 'conversation_gone'

export type RpcErrorCode = ProtocolErrorCode | HostOnlyCode

export function rpcError(message: string, code: RpcErrorCode = 'internal', more?: { retryable?: boolean; data?: unknown }): RpcError {
  return Object.assign(new Error(message), { code, ...more })
}

const answeredByPeer = new WeakSet<object>()

/** The error the other side of a link answered (transport/server.ts `answered`), told apart from a call that got no answer */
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

/** The word a refusal names its reason by (`data.reason`, protocol.md §5), here or a machine's; `reasonWord`: a word, not a sentence */
export const refusedReason = (err: unknown): string | null => reasonWord(asObj(asObj(err).data).reason)

/** A refusal whose reason an agent's tool words (design §10): the window's sentence, the fact as `data` (protocol.md §5) */
export function refusedWith<F extends { reason: string }>(sentence: string, fact: F): RpcError {
  return rpcError(sentence, 'refused', { data: fact })
}

/**
 * The person's star keeps a session out of the archive until it is taken off (design §6 "별"): what every archive that meets one throws. A refusal
 * with the word `starred` (`data.reason`), so a hub reads the fact from a machine's answer and words it itself (W24), never the machine's text
 */
export class Starred extends Error {
  readonly code = 'refused' as const
  readonly data = { reason: 'starred' }
  constructor() {
    super(STARRED_REFUSAL)
  }
}

/** Whether an archive was refused by the person's star: here, or on a linked machine (its answer's `data.reason`) */
export const isStarred = (err: unknown): boolean => err instanceof Starred || refusedReason(err) === 'starred'

/** A host with no app runtime (most tests): an app call, an attach and an app's view are refused with this */
export const NO_EXTERNAL_APPS = 'External apps are unavailable'

/** A service this host may lack (an `RpcServices` member), or the RPC error whose sentence says it is unavailable here */
export function requireService<T>(service: T | null | undefined, unavailable: string): T {
  if (service === undefined || service === null) throw rpcError(unavailable)
  return service
}
