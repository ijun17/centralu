import { REPORT_POST, REPORT_PREVIEW } from '@cc/protocol'
import { MARK_DRAGS } from '../transport/mark-drags.js'

const POST = `function post(m) { try { window.parent.postMessage({ ${REPORT_POST}: m }, '*') } catch (e) {} }`

export const LINK_RELAY_SCRIPT = `(function () {
  'use strict'
  ${POST}
  ${MARK_DRAGS}
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null
    if (!a) return
    var href = a.getAttribute('href') || ''
    if (href.charAt(0) === '#') return
    e.preventDefault()
    if (/^(https?:|mailto:)/i.test(a.href)) post({ kind: 'link', href: a.href })
  }, true)
})()`

export const CAPTURE_SCRIPT = `(function () {
  'use strict'
  ${POST}
  var W = 1280, H = 800, OUT_W = ${REPORT_PREVIEW.width}, OUT_H = ${REPORT_PREVIEW.height}
  function background() {
    var none = 'rgba(0, 0, 0, 0)'
    var b = getComputedStyle(document.body).backgroundColor
    if (!b || b === none) b = getComputedStyle(document.documentElement).backgroundColor
    return !b || b === none ? '#fff' : b
  }
  function capture() {
    var bg = background()
    var clone = document.documentElement.cloneNode(true)
    var from = document.querySelectorAll('canvas'), to = clone.querySelectorAll('canvas')
    for (var i = 0; i < from.length && i < to.length; i++) {
      try {
        var img = document.createElement('img')
        img.src = from[i].toDataURL()
        img.width = from[i].width
        img.height = from[i].height
        to[i].replaceWith(img)
      } catch (e) {}
    }
    clone.querySelectorAll('script').forEach(function (s) { s.remove() })
    clone.style.minHeight = H + 'px'
    clone.style.background = bg
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '"><foreignObject width="100%" height="100%">' +
      new XMLSerializer().serializeToString(clone) + '</foreignObject></svg>'
    var pic = new Image()
    pic.onload = function () {
      var c = document.createElement('canvas')
      c.width = OUT_W
      c.height = OUT_H
      var x = c.getContext('2d')
      x.fillStyle = bg
      x.fillRect(0, 0, OUT_W, OUT_H)
      x.scale(OUT_W / W, OUT_H / H)
      x.drawImage(pic, 0, 0)
      try {
        var url = c.toDataURL('image/png')
        post({ kind: 'preview', png: url.slice(url.indexOf(',') + 1) })
      } catch (e) {}
    }
    pic.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  }
  function later() {
    var fonts = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()
    fonts.then(function () { requestAnimationFrame(function () { requestAnimationFrame(capture) }) })
  }
  if (document.readyState === 'complete') later()
  else window.addEventListener('load', later)
})()`

export function captureOnly(html: string, nonce: string): string {
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? ''
  const policy = `<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-${nonce}'">`
  return `${doctype}${policy}${html.slice(doctype.length)}<script nonce="${nonce}">${CAPTURE_SCRIPT}</script>`
}
