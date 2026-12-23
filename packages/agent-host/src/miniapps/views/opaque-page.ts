import { buildViewCsp } from './csp.js'
import { withScript } from './drag-relay.js'
import { proxyPageHtml } from './proxy-page.js'

export const OPAQUE_PAGE_SANDBOX = 'allow-scripts'

export function opaquePage(html: string, hostOrigin: string, scripts: readonly string[]): { csp: string; body: string } {
  const doc = scripts.reduce(withScript, html)
  return { csp: buildViewCsp(undefined).policy, body: proxyPageHtml({ mode: 'opaque', hostOrigin, sandbox: OPAQUE_PAGE_SANDBOX, allow: '', html: doc }) }
}
