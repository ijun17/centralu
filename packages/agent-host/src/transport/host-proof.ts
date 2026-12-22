import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const CREDENTIAL_FILE_UNREADABLE = 'credential file unreadable'

export function hostProof(token: string, nonce: string): string {
  return createHmac('sha256', token).update(`centralu host proof v1\0${nonce}`).digest('base64url')
}

export function proofNonce(): string {
  return randomBytes(24).toString('base64url')
}

export function provesToken(token: string, nonce: string, mac: unknown): boolean {
  if (typeof mac !== 'string') return false
  const want = Buffer.from(hostProof(token, nonce))
  const got = Buffer.from(mac)
  return got.length === want.length && timingSafeEqual(got, want)
}

export function credentialProof(verifier: string, nonce: string): string {
  return createHmac('sha256', verifier).update(`centralu host proof v2\0${nonce}`).digest('base64url')
}

export function provesCredential(verifier: string, nonce: string, mac: unknown): boolean {
  if (typeof mac !== 'string') return false
  const want = Buffer.from(credentialProof(verifier, nonce))
  const got = Buffer.from(mac)
  return got.length === want.length && timingSafeEqual(got, want)
}
