import type { ProtocolErrorCode } from '@cc/protocol/client'

export function mockError(message: string, code: ProtocolErrorCode = 'internal'): Error & { code: ProtocolErrorCode } {
  return Object.assign(new Error(message), { code })
}
