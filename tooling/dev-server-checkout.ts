import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

export const CHECKOUT_PATH = '/__centralu/checkout'
export const MAIN_URL = 'http://127.0.0.1:5174'
export const REUSE_ENV = 'E2E_REUSE_MAIN_SERVER'

export const ownServer = (url: string) => ({ wait: { stdout: new RegExp(`${url}/`) }, timeout: 60_000 })

export const resolvedFolder = (dir: string): string => realpathSync.native(dir)

export const checkoutRoot = (): string => resolvedFolder(fileURLToPath(new URL('..', import.meta.url)))

export function checkoutMarker(live = false): Plugin {
  const body = JSON.stringify({ root: checkoutRoot() })
  return {
    name: 'centralu-checkout',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(CHECKOUT_PATH, (_req, res) => {
        res.setHeader('content-type', 'application/json')
        if (live) res.setHeader('centralu-dev-live', '1')
        res.end(body)
      })
    },
  }
}

export type Served = { root: string | null; waitedMs?: number }

export async function servedCheckout(url: string, timeoutMs = 2_000): Promise<Served | null> {
  let res: Response
  try {
    res = await fetch(new URL(CHECKOUT_PATH, url), { signal: AbortSignal.timeout(timeoutMs) })
  } catch (e) {
    return e instanceof Error && e.name === 'TimeoutError' ? { root: null, waitedMs: timeoutMs } : null
  }
  const body: unknown = await res.json().catch(() => null)
  const root = typeof body === 'object' && body !== null && 'root' in body && typeof body.root === 'string' ? body.root : null
  return { root }
}

export function reuseServer(url: string, served: Served | null, own: string, ci: boolean): boolean {
  if (served === null) return false
  if (served.waitedMs !== undefined) throw new Error(`${url} takes connections but did not answer within ${served.waitedMs / 1000} s, so this run cannot tell whose server it is (a hung one, or this checkout's own under load): stop it, or run again.`)
  if (served.root === own && !ci) return true
  if (served.root === own) throw new Error(`${url} is already served by this checkout's own dev server, and a CI run never reuses a server: stop it.`)
  const tested = 'The e2e run would test it in place of this branch: stop it'
  if (served.root) throw new Error(`${url} is already served by the dev server of another checkout, ${served.root}. ${tested}, or run e2e from that checkout.`)
  throw new Error(`${url} is already served by a server that is not this checkout's dev server (another program, or the \`pnpm dev\` of a checkout without its marker). ${tested}.`)
}

export async function tellMainServer(args: readonly string[], configOf: (args: string[]) => string, env: NodeJS.ProcessEnv, url = MAIN_URL): Promise<void> {
  delete env[REUSE_ENV]
  if (resolve(configOf([...args])) !== resolve('e2e/playwright.config.ts')) return
  env[REUSE_ENV] = String(reuseServer(url, await servedCheckout(url), checkoutRoot(), !!env.CI))
}
