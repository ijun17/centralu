import { buildFrameCsp, buildViewCsp } from './csp.js'
import type { OpaquePage } from './opaque-page.js'

const SANDBOX = 'allow-scripts allow-modals'

const STYLE = 'html{color-scheme:light dark}body{margin:0}iframe{display:block;border:0;width:1280px;height:100vh}'

const titleText = (words: string): string => words.replace(/&/g, '&amp;').replace(/</g, '&lt;')

export function printPage(documentUrl: string, title: string): OpaquePage {
  return {
    csp: buildFrameCsp("'none'", documentUrl),
    body: `<!doctype html><html><head><meta charset="utf-8"><title>${titleText(title)}</title><style>${STYLE}</style></head><body><iframe sandbox="${SANDBOX}" src="${documentUrl}"></iframe></body></html>`,
    documentCsp: `${buildViewCsp(undefined).policy}; sandbox ${SANDBOX}`,
  }
}
