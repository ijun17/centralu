import { buildProxyCsp, buildViewCsp } from './csp.js'
import { PROXY_SCRIPT_HASH, proxyPageHtml } from './proxy-page.js'

const SANDBOX = 'allow-scripts'

export type OpaquePage = { csp: string; body: string; documentCsp: string }

export function opaquePage(documentUrl: string, hostOrigin: string): OpaquePage {
  return {
    csp: buildProxyCsp(PROXY_SCRIPT_HASH, documentUrl),
    body: proxyPageHtml({ mode: 'opaque', hostOrigin, sandbox: SANDBOX, allow: '', src: documentUrl }),
    documentCsp: `${buildViewCsp(undefined).policy}; sandbox ${SANDBOX}`,
  }
}
