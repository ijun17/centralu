import { request } from 'node:http'
import { text } from 'node:stream/consumers'

export type HttpAsk = { method: 'GET' | 'POST'; auth: string; json?: string }

export function askHttpUntilAnswered(url: URL, { method, auth, json }: HttpAsk): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const asked = request(url, { method, auth, headers: { 'content-type': 'application/json' } }, (res) => {
      text(res).then((said) => resolve({ status: res.statusCode ?? 0, text: said }), reject)
    })
    asked.on('error', reject)
    asked.end(json)
  })
}
