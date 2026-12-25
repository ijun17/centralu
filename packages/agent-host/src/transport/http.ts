import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingHttpHeaders, RequestListener } from 'node:http'
import { errorMessage } from '@cc/protocol'
import { rpcError } from '../kernel/rpc-error.js'

type HttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'DELETE'

type HttpRequest = {
  method: string
  path: string
  query: URLSearchParams
  headers: IncomingHttpHeaders
  params: readonly string[]
}

export type HttpResponse = {
  status: number
  headers?: Readonly<Record<string, string>>
  body?: string | Buffer
}

export type HttpRoute = {
  method: HttpMethod
  path: string | RegExp
  handle(req: HttpRequest): HttpResponse | null | Promise<HttpResponse | null>
}

export type HttpGate =
  | { secret: string; routes: readonly HttpRoute[] }
  | { page(key: string, path: string): Promise<HttpResponse | null> }

const SECRET_MIN_LENGTH = 32
const SECRET_CHARS = /^[A-Za-z0-9_-]+$/

export function secretError(secret: string): string | null {
  if (secret.length < SECRET_MIN_LENGTH) return `HTTP secret must be at least ${SECRET_MIN_LENGTH} characters`
  if (!SECRET_CHARS.test(secret)) return 'HTTP secret must be URL-safe (A-Z a-z 0-9 _ -)'
  return null
}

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

type CompiledRoute = { route: HttpRoute; match: (path: string) => string[] | null }

function compile(route: HttpRoute): CompiledRoute {
  if (typeof route.path === 'string') {
    const exact = route.path
    return { route, match: (p) => (p === exact ? [] : null) }
  }
  const re = new RegExp(`^(?:${route.path.source})$`, route.path.flags.replace('g', ''))
  return { route, match: (p) => re.exec(p)?.slice(1) ?? null }
}

function routeLabel(route: HttpRoute): string {
  return `${route.method} ${typeof route.path === 'string' ? route.path : route.path.source}`
}

export function createHttpHandler(gate: HttpGate | undefined): RequestListener {
  if (gate && 'secret' in gate) {
    const err = secretError(gate.secret)
    if (err) throw rpcError(err)
  }
  const routes = gate && 'routes' in gate ? gate.routes.map(compile) : []

  return (req, res) => {
    const send = (r: HttpResponse) => {
      if (res.writableEnded || res.destroyed) return
      res.writeHead(r.status, { ...BASE_HEADERS, ...r.headers })
      res.end(r.body)
    }

    const answer = async (): Promise<HttpResponse> => {
      if (!gate) return NOT_FOUND
      let url: URL
      try {
        url = new URL(req.url ?? '/', 'http://127.0.0.1')
      } catch {
        return NOT_FOUND
      }
      const slash = url.pathname.indexOf('/', 1)
      const first = slash < 0 ? url.pathname.slice(1) : url.pathname.slice(1, slash)
      const path = slash < 0 ? '/' : url.pathname.slice(slash)
      if ('page' in gate) return (req.method === 'GET' && (await gate.page(first, path))) || NOT_FOUND
      if (!sameSecret(first, gate.secret)) return NOT_FOUND
      for (const { route, match } of routes) {
        if (route.method !== req.method) continue
        const params = match(path)
        if (!params) continue
        try {
          return (await route.handle({ method: req.method, path, query: url.searchParams, headers: req.headers, params })) ?? NOT_FOUND
        } catch (e) {
          console.error(`[agent-host] http route failed: ${routeLabel(route)}: ${(e as Error)?.message ?? String(e)}`)
          return { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: 'internal error' }
        }
      }
      return NOT_FOUND
    }

    void answer().then(send, (e) => {
      console.error(`[agent-host] http page failed: ${errorMessage(e)}`)
      send(NOT_FOUND)
    })
  }
}
