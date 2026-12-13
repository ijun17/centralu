import { createHmac } from 'node:crypto'
import { sameSecret } from './http.js'

const PREFIX = 'ccl1'
const LABEL = 'centralu limited token v1'

export function limitedToken(hostToken: string): string {
  return `${PREFIX}:${createHmac('sha256', hostToken).update(LABEL).digest('base64url')}`
}

export function isLimitedToken(hostToken: string, given: string): boolean {
  if (!given.startsWith(`${PREFIX}:`)) return false
  return sameSecret(given, limitedToken(hostToken))
}
