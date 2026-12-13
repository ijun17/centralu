import { createHash, randomBytes, randomInt } from 'node:crypto'
import type { DevTab } from '@cc/protocol'
import { DAY_MS } from '../kernel/time-constants.js'

const DEV_TAB_ORIGINS: ReadonlySet<string> = new Set(['http://127.0.0.1:5173', 'http://127.0.0.1:5174', 'http://localhost:5173', 'http://localhost:5174'])

export function isDevTabOrigin(origin: string | null | undefined): origin is string {
  return origin != null && DEV_TAB_ORIGINS.has(origin)
}

export const DEV_TAB_TRUST_MS = DAY_MS

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

type Grant = DevTab & { hash: string; holders: Set<number> }

const hashOf = (key: string): string => createHash('sha256').update(key).digest('hex')

export class DevTabs {
  private readonly grants = new Map<string, Grant>()
  private readonly codes = new Map<number, string>()

  constructor(
    private readonly now: () => number = Date.now,
    private readonly log: (line: string) => void = (line) => console.error(line),
  ) {}

  issueCode(socket: number): string {
    const pick = () => Array.from({ length: 3 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')
    const code = `${pick()}-${pick()}`
    this.codes.set(socket, code)
    return code
  }

  takeCode(socket: number, code: string): boolean {
    const given = this.codes.get(socket)
    this.codes.delete(socket)
    return given !== undefined && given === code
  }

  grant(origin: string, socket: number): { key: string; expiresAt: number } {
    this.sweep()
    this.release(socket, true)
    const key = randomBytes(32).toString('base64url')
    const grantedAt = this.now()
    const expiresAt = grantedAt + DEV_TAB_TRUST_MS
    const id = randomBytes(4).toString('hex')
    this.grants.set(hashOf(key), { id, origin, grantedAt, expiresAt, hash: hashOf(key), holders: new Set([socket]) })
    this.log(`[dev-tabs] trusted the dev browser tab at ${origin} (grant ${id}) until ${new Date(expiresAt).toISOString()}`)
    return { key, expiresAt }
  }

  restore(key: string, origin: string | null, socket: number): boolean {
    this.sweep()
    const g = this.grants.get(hashOf(key))
    if (!g || g.origin !== origin) return false
    this.release(socket)
    g.holders.add(socket)
    return true
  }

  trusts(socket: number): boolean {
    for (const g of this.grants.values()) if (g.holders.has(socket)) return g.expiresAt > this.now()
    return false
  }

  release(socket: number, dropHeld = false): void {
    this.codes.delete(socket)
    for (const [hash, g] of this.grants) {
      if (!g.holders.delete(socket)) continue
      if (dropHeld && g.holders.size === 0) this.grants.delete(hash)
    }
  }

  list(): DevTab[] {
    this.sweep()
    return [...this.grants.values()].map(({ id, origin, grantedAt, expiresAt }) => ({ id, origin, grantedAt, expiresAt })).sort((a, b) => a.grantedAt - b.grantedAt)
  }

  revoke(id: string): void {
    for (const [hash, g] of this.grants) {
      if (g.id !== id) continue
      this.grants.delete(hash)
      this.log(`[dev-tabs] took back the trust of the dev browser tab at ${g.origin} (grant ${id}), held by ${g.holders.size} socket(s)`)
    }
  }

  private sweep(): void {
    const now = this.now()
    for (const [hash, g] of this.grants) if (g.expiresAt <= now) this.grants.delete(hash)
  }
}
