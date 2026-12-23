import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const NOTICE_META = 'centralu/notice'

export class NoticeAddresses {
  private key: Buffer | null = null

  constructor(private readonly keyFile: string) {}

  mint(appKey: string, sessionId: string): string | null {
    const key = this.loadKey()
    return key ? `${sessionId}.${this.mac(key, appKey, sessionId)}` : null
  }

  open(appKey: string, address: string): string | null {
    const dot = address.lastIndexOf('.')
    if (dot <= 0) return null
    const sessionId = address.slice(0, dot)
    const key = this.loadKey()
    if (!key) return null
    const want = Buffer.from(this.mac(key, appKey, sessionId))
    const got = Buffer.from(address.slice(dot + 1))
    return want.length === got.length && timingSafeEqual(want, got) ? sessionId : null
  }

  private mac(key: Buffer, appKey: string, sessionId: string): string {
    return createHmac('sha256', key).update(`${appKey}\n${sessionId}`).digest('base64url').slice(0, 32)
  }

  private loadKey(): Buffer | null {
    if (this.key) return this.key
    try {
      this.key = Buffer.from(readFileSync(this.keyFile, 'utf8').trim(), 'base64url')
      if (this.key.length >= 32) return this.key
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error(`[mini apps] the notice key ${this.keyFile} does not read: ${(e as Error).message}`)
        this.key = null
        return null
      }
    }
    try {
      const fresh = randomBytes(32)
      mkdirSync(dirname(this.keyFile), { recursive: true })
      writeFileSync(this.keyFile, `${fresh.toString('base64url')}\n`, { mode: 0o600, flag: 'wx' })
      this.key = fresh
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
        this.key = null
        return this.loadKeyOnce()
      }
      console.error(`[mini apps] the notice key ${this.keyFile} could not be written: ${(e as Error).message}`)
      this.key = null
    }
    return this.key
  }

  private loadKeyOnce(): Buffer | null {
    try {
      const k = Buffer.from(readFileSync(this.keyFile, 'utf8').trim(), 'base64url')
      this.key = k.length >= 32 ? k : null
    } catch {
      this.key = null
    }
    return this.key
  }
}
