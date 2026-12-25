import { createHash } from 'node:crypto'

export type ProxyPageConfig =
  | { mode: 'opaque'; hostOrigin: string; sandbox: string; allow: string; html: string }
  | { mode: 'opaque'; hostOrigin: string; sandbox: string; allow: string; src: string }
  | { mode: 'app'; hostOrigin: string; sandbox: string; allow: string; src: string; appOrigin: string }

export const PROXY_SCRIPT = `(function () {
  'use strict'
  var cfg = JSON.parse(document.getElementById('cc-view-config').textContent)
  var HOST = cfg.hostOrigin
  var root = document.documentElement
  function scheme(theme) {
    if (theme === 'light' || theme === 'dark') root.style.colorScheme = theme
  }
  var asked = /(?:^#|&)color-scheme=(light|dark)(?:&|$)/.exec(location.hash)
  if (asked) scheme(asked[1])
  function follow(d) {
    if (!d || typeof d !== 'object') return
    var ctx = d.method === 'ui/notifications/host-context-changed' ? d.params : d.result && d.result.hostContext
    if (ctx && typeof ctx === 'object') scheme(ctx.theme)
  }
  var inner = document.createElement('iframe')
  inner.setAttribute('sandbox', cfg.sandbox)
  if (cfg.allow) inner.setAttribute('allow', cfg.allow)
  inner.setAttribute('title', 'mini app view')
  document.body.appendChild(inner)
  var toInner = cfg.mode === 'app' ? cfg.appOrigin : '*'
  var innerOrigin = cfg.mode === 'app' ? cfg.appOrigin : 'null'
  window.addEventListener('message', function (e) {
    if (e.source === window.parent) {
      if (e.origin !== HOST) return
      follow(e.data)
      if (inner.contentWindow) inner.contentWindow.postMessage(e.data, toInner)
      return
    }
    if (e.source === inner.contentWindow && e.source !== null) {
      if (e.origin !== innerOrigin) return
      window.parent.postMessage(e.data, HOST)
    }
  })
  if (cfg.src) inner.src = cfg.src
  else inner.srcdoc = cfg.html
})()`

export const PROXY_SCRIPT_HASH = `sha256-${createHash('sha256').update(PROXY_SCRIPT).digest('base64')}`

function embedJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

const DEFAULT_COLOR_SCHEME = 'dark'

export function proxyPageHtml(config: ProxyPageConfig): string {
  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8"><title>mini app view</title>',
    `<meta name="color-scheme" content="${DEFAULT_COLOR_SCHEME}">`,
    '<style>html,body{margin:0;height:100%;background:transparent;overflow:hidden}iframe{border:0;width:100%;height:100%;display:block}</style>',
    '</head><body>',
    `<script type="application/json" id="cc-view-config">${embedJson(config)}</script>`,
    `<script>${PROXY_SCRIPT}</script>`,
    '</body></html>',
  ].join('')
}
