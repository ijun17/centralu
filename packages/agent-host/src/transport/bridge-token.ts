import { createHmac } from 'node:crypto'
import { isSessionId } from '@cc/protocol'
import { sameSecret } from './http.js'

const PREFIX = 'ccb1'

function mac(hostToken: string, sessionId: string): string {
  return createHmac('sha256', hostToken).update(`centralu bridge token v1\0${sessionId}`).digest('base64url')
}

export function bridgeToken(hostToken: string, sessionId: string): string {
  return `${PREFIX}:${sessionId}:${mac(hostToken, sessionId)}`
}

export function bridgeSessionOf(hostToken: string, given: string): string | null {
  const parts = given.split(':')
  if (parts.length !== 3 || parts[0] !== PREFIX) return null
  const sessionId = parts[1]!
  if (!isSessionId(sessionId)) return null
  return sameSecret(parts[2]!, mac(hostToken, sessionId)) ? sessionId : null
}

const BRIDGE_METHODS: ReadonlySet<string> = new Set([
  'assistant.tools',
  'assistant.tool',
])

export function bridgeRefusal(boundSession: string, method: string, params: unknown): string | null {
  if (!BRIDGE_METHODS.has(method)) return `A Codex bridge's credential cannot call ${method}`
  const sessionId = (params as { sessionId?: unknown } | null | undefined)?.sessionId
  if (sessionId !== boundSession) return `This Codex bridge's credential is for another session`
  return null
}
