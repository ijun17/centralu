import { createHmac, createPrivateKey, createPublicKey, verify } from 'node:crypto'

export const LINK_NONCE_BYTES = 24
const LINK_PUBLIC_KEY_BYTES = 32
const LINK_SIGNATURE_BYTES = 64

const CONTEXT_LABEL = 'centralu link v1'
const HOST_ROLE_LABEL = 'centralu link host v1'
const HOST_KEY_LABEL = 'centralu host key v1'
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')
const P = 2n ** 255n - 19n

function decodeBase64url(text, bytes) {
  if (typeof text !== 'string') return null
  const raw = Buffer.from(text, 'base64url')
  if (raw.length !== bytes || raw.toString('base64url') !== text) return null
  return raw
}

function yOf(raw) {
  let y = 0n
  for (let i = raw.length - 1; i >= 0; i--) y = (y << 8n) | BigInt(i === raw.length - 1 ? raw[i] & 0x7f : raw[i])
  return y
}

const SMALL_ORDER_Y = [
  0n,
  1n,
  P - 1n,
  yOf(Buffer.from('26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05', 'hex')),
  yOf(Buffer.from('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a', 'hex')),
]

export function parseLinkPublicKey(text) {
  const raw = decodeBase64url(text, LINK_PUBLIC_KEY_BYTES)
  if (!raw) return null
  const y = yOf(raw)
  if (y >= P || SMALL_ORDER_Y.includes(y)) return null
  let key
  try {
    key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' })
  } catch {
    return null
  }
  return key.asymmetricKeyType === 'ed25519' ? { text, raw, key } : null
}

export function hostLinkPublicKey(key) {
  if (typeof key !== 'string' || key.length === 0) throw new Error('The host key is empty')
  const seed = createHmac('sha256', key).update(HOST_KEY_LABEL).digest()
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' })
  const der = createPublicKey(priv).export({ format: 'der', type: 'spki' })
  const text = der.subarray(SPKI_PREFIX.length).toString('base64url')
  if (!parseLinkPublicKey(text)) throw new Error('The derived host key was refused')
  return text
}

function encodeFields(parts) {
  const out = []
  for (const part of parts) {
    if (typeof part === 'string' && Array.from(part).some((c) => c.codePointAt(0) > 0x7f)) throw new Error('A field string is ASCII')
    const b = typeof part === 'string' ? Buffer.from(part, 'ascii') : Buffer.from(part)
    const len = Buffer.alloc(4)
    len.writeUInt32BE(b.length)
    out.push(len, b)
  }
  return Buffer.concat(out)
}

function linkAddress(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? `127.0.0.1:${port}` : null
}

export function linkTranscript({ hubNonce, hostNonce, hostKey, hubKey, keyId, address }) {
  const nh = decodeBase64url(hubNonce, LINK_NONCE_BYTES)
  const ns = decodeBase64url(hostNonce, LINK_NONCE_BYTES)
  const pm = parseLinkPublicKey(hostKey)
  const ph = parseLinkPublicKey(hubKey)
  if (!nh || !ns || !pm || !ph) return null
  if (typeof keyId !== 'string' || !/^[0-9a-f]{8}$/.test(keyId)) return null
  if (typeof address !== 'string' || !/^127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(address) || linkAddress(Number(address.slice(10))) !== address) return null
  return encodeFields([CONTEXT_LABEL, nh, ns, pm.raw, ph.raw, keyId, address])
}

export function signedHostKey(proof, { hubNonce, hubKey, keyId, port }) {
  if (proof?.kind !== 'proof' || proof.nonce !== hubNonce) return null
  const pm = parseLinkPublicKey(proof.hostKey)
  const sig = decodeBase64url(proof.sig, LINK_SIGNATURE_BYTES)
  if (!pm || !sig) return null
  const t = linkTranscript({ hubNonce, hostNonce: proof.hostNonce, hostKey: proof.hostKey, hubKey, keyId, address: linkAddress(port) })
  if (!t) return null
  try {
    return verify(null, Buffer.concat([encodeFields([HOST_ROLE_LABEL]), t]), pm.key, sig) ? pm.text : null
  } catch {
    return null
  }
}
