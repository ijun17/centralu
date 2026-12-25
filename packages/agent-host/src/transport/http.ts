import { createHash, timingSafeEqual } from 'node:crypto'
import type { RequestListener } from 'node:http'
import { errorMessage } from '@cc/protocol'

export type HttpResponse = {
  status: number
  headers?: Readonly<Record<string, string>>
  body?: string | Buffer
}

export type HttpGate = { page(key: string, path: string): Promise<HttpResponse | null> }

export function sameSecret(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

const BASE_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}

const NOT_FOUND: HttpResponse = { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: 'not found' }

export function createHttpHandler(gate: HttpGate | undefined): RequestListener {
  return (req, res) => {
    const send = (r: HttpResponse) => {
      if (res.writableEnded || res.destroyed) return
      res.writeHead(r.status, { ...BASE_HEADERS, ...r.headers })
      res.end(r.body)
    }

    const answer = async (): Promise<HttpResponse> => {
      if (!gate || req.method !== 'GET') return NOT_FOUND
      let url: URL
      try {
        url = new URL(req.url ?? '/', 'http://127.0.0.1')
      } catch {
        return NOT_FOUND
      }
      const slash = url.pathname.indexOf('/', 1)
      const key = slash < 0 ? url.pathname.slice(1) : url.pathname.slice(1, slash)
      const path = slash < 0 ? '/' : url.pathname.slice(slash)
      return (await gate.page(key, path)) ?? NOT_FOUND
    }

    void answer().then(send, (e) => {
      console.error(`[agent-host] http page failed: ${errorMessage(e)}`)
      send(NOT_FOUND)
    })
  }
}
