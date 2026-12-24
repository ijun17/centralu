import { isObj } from '../kernel/json-value.js'

const PORTS = [5173, 5174]
const ANSWER_MS = 1_000

async function isLive(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/__centralu/checkout`, { redirect: 'error', signal: AbortSignal.timeout(ANSWER_MS) })
    const body: unknown = await res.json()
    return isObj(body) && body.live === true
  } catch {
    return false
  }
}

export async function liveDevServer(ports: readonly number[] = PORTS): Promise<string | null> {
  const urls = ports.map((port) => `http://127.0.0.1:${port}`)
  const live = await Promise.all(urls.map(isLive))
  return urls.find((_url, i) => live[i]) ?? null
}
