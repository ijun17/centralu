import { randomBytes, type KeyObject } from 'node:crypto'
import { LINK_NONCE_BYTES } from '@cc/protocol'
import type { KeyCredential } from '../lifecycle/serve-credentials.js'
import {
  decodeBase64url,
  hostLinkKey,
  linkAddressOfDoor,
  linkAddressOfSocket,
  linkTranscript,
  parseLinkPublicKey,
  signLink,
  verifyLink,
  type LinkPublicKey,
} from './link-keys.js'

export type KeyProve = {
  hubNonce: string
  hostNonce: string
  keyId: string
  address: string
}

export function linkAddressOf(frontDoor: string | undefined, localAddress: string | undefined, localPort: number | undefined): string | null {
  return frontDoor !== undefined ? linkAddressOfDoor(frontDoor) : linkAddressOfSocket(localAddress, localPort)
}

export class HostSigningKey {
  private derived: { privateKey: KeyObject; publicKey: LinkPublicKey } | null = null
  constructor(private readonly key: string) {}

  get pair(): { privateKey: KeyObject; publicKey: LinkPublicKey } {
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
