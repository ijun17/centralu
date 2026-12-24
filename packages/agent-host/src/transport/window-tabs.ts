import { randomBytes } from 'node:crypto'

const CODE_MS = 5 * 60_000
const KEY_CHARS = 43

export type HeldCredential = { id: string; publicKey?: string }

export type WindowTab = { code: string; credential: HeldCredential | undefined }

type Entry = { key: string | null; until: number; credential: HeldCredential | undefined }

export class WindowTabs {
  private readonly tabs = new Map<string, Entry>()

  constructor(
    private readonly end: (code: string) => void,
    private readonly now: () => number = Date.now,
  ) {}

  code(credential: HeldCredential | undefined): string {
    for (const [code, tab] of this.tabs) if (tab.key === null && tab.until <= this.now()) this.tabs.delete(code)
    const code = randomBytes(32).toString('base64url')
    this.tabs.set(code, { key: null, until: this.now() + CODE_MS, credential })
    return code
  }

  enter(token: string): WindowTab | null {
    const [code = '', key = ''] = token.split('.')
    const tab = this.tabs.get(code)
    if (!tab || key.length < KEY_CHARS) return null
    const fresh = tab.until > this.now()
    if (tab.key === null && fresh) tab.key = key
    if (tab.key === key) return { code, credential: tab.credential }
    if (fresh) {
      this.tabs.delete(code)
      this.end(code)
    }
    return null
  }
}
