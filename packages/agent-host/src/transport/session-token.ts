import { createHmac } from 'node:crypto'
import { isSessionId } from '@cc/protocol'
import { sameSecret } from './http.js'

const PREFIX = 'ccs1'

function mac(hostToken: string, sessionId: string): string {
  return createHmac('sha256', hostToken).update(`centralu session token v1\0${sessionId}`).digest('base64url')
}

export function sessionToken(hostToken: string, sessionId: string): string {
  return `${PREFIX}:${sessionId}:${mac(hostToken, sessionId)}`
}

export function sessionOfToken(hostToken: string, given: string): string | null {
  const [prefix, sessionId, givenMac, ...rest] = given.split(':')
  if (prefix !== PREFIX || sessionId === undefined || givenMac === undefined || rest.length > 0) return null
  if (!isSessionId(sessionId)) return null
  return sameSecret(givenMac, mac(hostToken, sessionId)) ? sessionId : null
}
