import { LimitsFailure } from './failure.js'

const ASK_MS = 5_000

export type FixedRequest = {
  method: 'GET' | 'POST'
  token: { scheme: 'Bearer' | 'token'; value: string }
  headers?: Readonly<Record<string, string>>
  body?: string
}

export async function askFixed(what: string, url: string, request: FixedRequest, fetchFn: typeof fetch = fetch): Promise<unknown> {
  let status: number
  let text: string
  try {
    const own = Object.entries(request.headers ?? {}).filter(([name]) => !/^(?:authorization|accept)$/i.test(name))
    const headers = { ...Object.fromEntries(own), Authorization: `${request.token.scheme} ${request.token.value}`, Accept: 'application/json' }
    const res = await fetchFn(url, { method: request.method, headers, body: request.body, redirect: 'error', signal: AbortSignal.timeout(ASK_MS) })
    status = res.status
    text = await res.text()
  } catch (e) {
    throw new LimitsFailure('unreachable', `${what}: ${e instanceof Error ? e.name : 'failed'}`)
  }
  if (status === 401) throw new LimitsFailure('signed-out', `${what}: HTTP 401`)
  if (status >= 500 || status === 429) throw new LimitsFailure('unreachable', `${what}: HTTP ${status}`)
  if (status < 200 || status >= 300) throw new LimitsFailure('refused', `${what}: HTTP ${status}`)
  try {
    const answer: unknown = JSON.parse(text)
    return answer
  } catch {
    throw new LimitsFailure('unreadable', `${what}: not JSON`)
  }
}
