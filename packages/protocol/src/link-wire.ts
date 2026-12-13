export const LINK_NONCE_BYTES = 24
export const LINK_PUBLIC_KEY_BYTES = 32
export const LINK_SIGNATURE_BYTES = 64

export function base64urlLength(bytes: number): number {
  return Math.ceil((bytes * 4) / 3)
}

export function base64urlShape(bytes: number): RegExp {
  return new RegExp(`^[A-Za-z0-9_-]{${base64urlLength(bytes)}}$`)
}
