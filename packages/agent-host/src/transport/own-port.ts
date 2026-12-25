import { randomBytes } from 'node:crypto'
import { sleep } from '../timing.js'
import { sameSecret, type HttpGate, type HttpResponse } from './http.js'

export type AskAround = (url: string, answerMs: number, withinMs: number) => Promise<{ said: string } | 'silent' | 'nobody' | 'cannot ask'>

export const PORTS_TRIED = 20

const FIRST_PORT_LEFT_ALONE = 20_000

const ONE_ASK_MS = 1000

const BETWEEN_ASKS_MS = 100

const ASKING_MS = 3000

export function nextPort(first: number, port: number): number | null {
  const next = port + 1
  return next < first + PORTS_TRIED && next < FIRST_PORT_LEFT_ALONE ? next : null
}

export class OwnPort implements HttpGate {
  private asked: { word: string; answer: string } | null = null

  constructor(private readonly pages: HttpGate | undefined) {}

  async page(key: string, path: string): Promise<HttpResponse | null> {
    if (this.asked && path === '/' && sameSecret(key, this.asked.word)) return { status: 200, body: this.asked.answer }
    return (await this.pages?.page(key, path)) ?? null
  }

  async isOwn(port: number, around: AskAround, now: () => number = Date.now): Promise<boolean> {
    const asked = { word: randomBytes(24).toString('hex'), answer: randomBytes(24).toString('hex') }
    this.asked = asked
    const until = now() + ASKING_MS
    let silent = false
    try {
      for (;;) {
        const left = until - now()
        const heard = await around(`http://127.0.0.1:${port}/${asked.word}`, Math.min(ONE_ASK_MS, left), left)
        if (typeof heard === 'object') return heard.said === asked.answer
        if (heard === 'cannot ask') return true
        silent ||= heard === 'silent'
        await sleep(BETWEEN_ASKS_MS)
        if (now() >= until) return !silent
      }
    } finally {
      this.asked = null
    }
  }
}
