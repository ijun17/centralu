import { randomBytes } from 'node:crypto'
import { LINK_NONCE_BYTES } from '@cc/protocol'
import type { KeyCredential } from '../lifecycle/serve-credentials.js'
import {
  decodeBase64url,
  hostLinkKey,
  linkAddress,
  linkTranscript,
  parseLinkPublicKey,
  signLink,
  verifyLink,
  type LinkKeyPair,
} from './link-keys.js'

export type KeyProve = {
  hubNonce: string
  hostNonce: string
  keyId: string
  address: string
}

export class HostSigningKey {
  private derived: LinkKeyPair | null = null
  constructor(private readonly key: string) {}

  get pair(): LinkKeyPair {
    this.derived ??= hostLinkKey(this.key)
    return this.derived
  }
}

export type KeyProveRefusal = 'malformed' | 'withdrawn'

export function answerKeyProve(input: {
  signing: HostSigningKey
  nonce: string
  keyId: string
  entry: KeyCredential | undefined
  address: string | null
}): { refused: KeyProveRefusal } | { pending: KeyProve; fields: { hostNonce: string; hostKey: string; sig: string } } {
  if (!decodeBase64url(input.nonce, LINK_NONCE_BYTES) || input.address === null) return { refused: 'malformed' }
  if (!input.entry || input.entry.id !== input.keyId || !parseLinkPublicKey(input.entry.publicKey)) return { refused: 'withdrawn' }
  const { privateKey, publicKey } = input.signing.pair
  const hostNonce = randomBytes(LINK_NONCE_BYTES).toString('base64url')
  const transcript = linkTranscript({ hubNonce: input.nonce, hostNonce, hostKey: publicKey.text, hubKey: input.entry.publicKey, keyId: input.keyId, address: input.address })
  if (!transcript) return { refused: 'malformed' }
  return {
    pending: { hubNonce: input.nonce, hostNonce, keyId: input.keyId, address: input.address },
    fields: { hostNonce, hostKey: publicKey.text, sig: signLink('host', privateKey, transcript) },
  }
}

export function verifyKeyHello(input: {
  signing: HostSigningKey
  pending: KeyProve | null
  auth: { key: string; sig: string } | undefined
  keys: readonly KeyCredential[]
}): KeyCredential | null {
  const { pending, auth } = input
  if (!pending || !auth || auth.key !== pending.keyId) return null
  const entry = input.keys.find((k) => k.id === pending.keyId)
  const hubKey = entry ? parseLinkPublicKey(entry.publicKey) : null
  if (!entry || !hubKey) return null
  const transcript = linkTranscript({
    hubNonce: pending.hubNonce,
    hostNonce: pending.hostNonce,
    hostKey: input.signing.pair.publicKey.text,
    hubKey: hubKey.text,
    keyId: pending.keyId,
    address: pending.address,
  })
  if (!transcript) return null
  return verifyLink('hub', hubKey, transcript, auth.sig) ? entry : null
}

export type LinkAuth = { key: LinkKeyPair; keyId: string; hostKey: string; port: number }

export function answerHostProof({ key, keyId, hostKey, port }: LinkAuth, hubNonce: string, proof: Record<string, unknown>): { key: string; sig: string } | null {
  const host = parseLinkPublicKey(hostKey)
  const address = linkAddress(port)
  if (!host || !address || proof.hostKey !== hostKey || typeof proof.hostNonce !== 'string') return null
  const transcript = linkTranscript({ hubNonce, hostNonce: proof.hostNonce, hostKey, hubKey: key.publicKey.text, keyId, address })
  return transcript && verifyLink('host', host, transcript, proof.sig) ? { key: keyId, sig: signLink('hub', key.privateKey, transcript) } : null
}
