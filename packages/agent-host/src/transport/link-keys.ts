import { createHmac, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto'
import { LINK_NONCE_BYTES, LINK_PUBLIC_KEY_BYTES, LINK_SIGNATURE_BYTES } from '@cc/protocol'
import { CREDENTIAL_ID_RE } from '../lifecycle/credential-id.js'

export const LINK_AUTH_MARKER = 'centralu link auth v1'

const CONTEXT_LABEL = 'centralu link v1'
const ROLE_LABEL = { hub: 'centralu link hub v1', host: 'centralu link host v1' } as const
const HOST_KEY_LABEL = 'centralu host key v1'

export type LinkRole = keyof typeof ROLE_LABEL

export function decodeBase64url(text: unknown, bytes: number): Buffer | null {
  if (typeof text !== 'string') return null
  const raw = Buffer.from(text, 'base64url')
  if (raw.length !== bytes || raw.toString('base64url') !== text) return null
  return raw
}

const P = 2n ** 255n - 19n

const SMALL_ORDER_Y: readonly bigint[] = [
  0n,
  1n,
  P - 1n,
  yOf(Buffer.from('26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05', 'hex')),
  yOf(Buffer.from('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a', 'hex')),
]

function yOf(raw: Uint8Array): bigint {
  let y = 0n
  for (let i = raw.length - 1; i >= 0; i--) {
    const b = raw[i] ?? 0
    y = (y << 8n) | BigInt(i === raw.length - 1 ? b & 0x7f : b)
  }
  return y
}

const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

const PARSED = new WeakSet<object>()

export class LinkPublicKey {
  private constructor(
    readonly text: string,
    readonly raw: Buffer,
    readonly key: KeyObject,
  ) {}

  static parse(text: unknown): LinkPublicKey | null {
    if (typeof text !== 'string') return null
    const raw = decodeBase64url(text, LINK_PUBLIC_KEY_BYTES)
    if (!raw) return null
    const y = yOf(raw)
    if (y >= P) return null
    if (SMALL_ORDER_Y.includes(y)) return null
    let key: KeyObject
    try {
      key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' })
    } catch {
      return null
    }
    if (key.asymmetricKeyType !== 'ed25519') return null
    const parsed = Object.freeze(new LinkPublicKey(text, raw, key))
    PARSED.add(parsed)
    return parsed
  }

  static is(value: unknown): value is LinkPublicKey {
    return typeof value === 'object' && value !== null && PARSED.has(value)
  }
}

export function parseLinkPublicKey(text: unknown): LinkPublicKey | null {
  return LinkPublicKey.parse(text)
}

export function linkPublicKeyOf(key: KeyObject): LinkPublicKey | null {
  const pub = key.type === 'private' ? createPublicKey(key) : key
  if (pub.asymmetricKeyType !== 'ed25519') return null
  const der = pub.export({ format: 'der', type: 'spki' })
  return parseLinkPublicKey(der.subarray(SPKI_PREFIX.length).toString('base64url'))
}

export function linkPrivateKeyOfSeed(seed: Uint8Array): KeyObject {
  if (seed.length !== 32) throw new Error('An Ed25519 seed is 32 bytes')
  return createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' })
}

export function hostLinkKey(hostKey: string): { privateKey: KeyObject; publicKey: LinkPublicKey } {
  if (typeof hostKey !== 'string' || hostKey.length === 0) throw new Error('The host key is empty')
  const privateKey = linkPrivateKeyOfSeed(createHmac('sha256', hostKey).update(HOST_KEY_LABEL).digest())
  const publicKey = linkPublicKeyOf(privateKey)
  if (!publicKey) throw new Error('The derived host key was refused')
  return { privateKey, publicKey }
}

const MAX_PORT = 65535
const ADDRESS_PREFIX = '127.0.0.1:'
const DOOR_PREFIX = 'ws://'

export function linkAddress(port: unknown): string | null {
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > MAX_PORT) return null
  return `${ADDRESS_PREFIX}${port}`
}

export function readLinkAddress(text: unknown): string | null {
  if (typeof text !== 'string' || !text.startsWith(ADDRESS_PREFIX)) return null
  return linkAddress(Number(text.slice(ADDRESS_PREFIX.length))) === text ? text : null
}

export function linkAddressOfSocket(localAddress: string | undefined, localPort: number | undefined): string | null {
  if (localAddress !== '127.0.0.1' && localAddress !== '::ffff:127.0.0.1') return null
  return linkAddress(localPort)
}

export function linkAddressOfDoor(frontDoor: unknown): string | null {
  return typeof frontDoor === 'string' && frontDoor.startsWith(DOOR_PREFIX) ? readLinkAddress(frontDoor.slice(DOOR_PREFIX.length)) : null
}

export function encodeFields(parts: readonly (Uint8Array | string)[]): Buffer {
  const out: Buffer[] = []
  for (const part of parts) {
    if (typeof part === 'string' && Array.from(part).some((c) => (c.codePointAt(0) ?? 0) > 0x7f)) throw new Error('A field string is ASCII')
    const b = typeof part === 'string' ? Buffer.from(part, 'ascii') : Buffer.from(part)
    const len = Buffer.alloc(4)
    len.writeUInt32BE(b.length)
    out.push(len, b)
  }
  return Buffer.concat(out)
}

export type LinkTranscriptInput = {
  hubNonce: string
  hostNonce: string
  hostKey: string
  hubKey: string
  keyId: string
  address: string
}

export function linkTranscript(input: LinkTranscriptInput): Buffer | null {
  const hubNonce = decodeBase64url(input.hubNonce, LINK_NONCE_BYTES)
  const hostNonce = decodeBase64url(input.hostNonce, LINK_NONCE_BYTES)
  const hostKey = parseLinkPublicKey(input.hostKey)
  const hubKey = parseLinkPublicKey(input.hubKey)
  if (!hubNonce || !hostNonce || !hostKey || !hubKey) return null
  if (typeof input.keyId !== 'string' || !CREDENTIAL_ID_RE.test(input.keyId)) return null
  const address = readLinkAddress(input.address)
  if (!address) return null
  return encodeFields([CONTEXT_LABEL, hubNonce, hostNonce, hostKey.raw, hubKey.raw, input.keyId, address])
}

function signedBytes(role: LinkRole, transcript: Uint8Array): Buffer {
  return Buffer.concat([encodeFields([ROLE_LABEL[role]]), transcript])
}

export function signLink(role: LinkRole, privateKey: KeyObject, transcript: Uint8Array): string {
  return sign(null, signedBytes(role, transcript), privateKey).toString('base64url')
}

export function verifyLink(role: LinkRole, publicKey: LinkPublicKey, transcript: Uint8Array, sig: unknown): boolean {
  if (!LinkPublicKey.is(publicKey)) return false
  const raw = decodeBase64url(sig, LINK_SIGNATURE_BYTES)
  if (!raw) return false
  try {
    return verify(null, signedBytes(role, transcript), publicKey.key, raw)
  } catch {
    return false
  }
}
