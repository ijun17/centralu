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
  var IMAGES_MS = 3000
  function background() {
    var none = 'rgba(0, 0, 0, 0)'
    var b = getComputedStyle(document.body).backgroundColor
    if (!b || b === none) b = getComputedStyle(document.documentElement).backgroundColor
    if (b && b !== none) return b
    var blank = document.body.appendChild(document.createElement('i'))
    blank.style.backgroundColor = 'Canvas'
    b = getComputedStyle(blank).backgroundColor
    blank.remove()
    return b
  }
  function schemeShown(mode) {
    var asked = getComputedStyle(document.documentElement).colorScheme
    var meta = document.querySelector('meta[name="color-scheme"]')
    if (asked === 'normal' && meta) asked = meta.content
    return /dark/.test(asked) && (mode === 'dark' || !/light/.test(asked)) ? 'dark' : 'light'
  }
  function picture(page, scheme) {
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" style="color-scheme:' + scheme + '"><foreignObject width="100%" height="100%">' +
      new XMLSerializer().serializeToString(page) + '</foreignObject></svg>'
    return new Promise(function (loaded, failed) {
      var pic = new Image()
      pic.onload = function () { loaded(pic) }
      pic.onerror = failed
      pic.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    })
  }
  function emptyBelow(all, copies) {
    var kept = new Set([document.body])
    all.forEach(function (el) {
      if (el.getBoundingClientRect().top < H) for (var up = el; !kept.has(up); up = up.parentNode) kept.add(up)
    })
    all.forEach(function (el, i) {
      var shown = getComputedStyle(el), copy = copies[i], picture = el.tagName === 'IMG'
      if (kept.has(el)) return shown.display === 'table-cell' && (copy.style.width = shown.width)
      if (!kept.has(el.parentNode)) return
      if (el.ownerSVGElement) return copy.remove()
      if (shown.display === 'inline' && !picture && el.tagName !== 'svg') return kept.add(el)
      copy.replaceChildren()
      copy.style.width = shown.width
      copy.style.height = shown.height
      copy.style.visibility = 'hidden'
      if (picture) copy.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='
    })
  }
  function holdImages(copies) {
    var held = []
    Array.from(document.images).forEach(function (img, i) {
      var r = img.getBoundingClientRect()
      var left = Math.ceil(Math.max(0, r.left) * OUT_W / W), right = Math.floor(Math.min(W, r.right) * OUT_W / W)
      var top = Math.ceil(Math.max(0, r.top) * OUT_H / H), bottom = Math.floor(Math.min(H, r.bottom) * OUT_H / H)
      if (img.naturalWidth && left < right && top < bottom) held.push({ copy: copies[i], left: left, right: right, top: top, bottom: bottom })
    })
    return held
  }
  function sameIn(box, now, bare) {
    for (var y = box.top; y < box.bottom; y++)
      for (var i = (y * OUT_W + box.left) * 4, end = (y * OUT_W + box.right) * 4; i < end; i++) if (now[i] !== bare[i]) return false
    return true
  }
  function capture() {
    var bg = background()
    var mode = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', scheme = schemeShown(mode)
    var clone = document.documentElement.cloneNode(true)
    document.documentElement.style.setProperty('overflow', 'hidden', 'important')
    var held = holdImages(Array.from(clone.getElementsByTagName('img')))
    var from = Array.from(document.getElementsByTagName('canvas')), to = Array.from(clone.getElementsByTagName('canvas'))
    emptyBelow(Array.from(document.body.getElementsByTagName('*')), Array.from(clone.getElementsByTagName('body')[0].getElementsByTagName('*')))
    for (var i = 0; i < from.length && i < to.length; i++) {
      try {
        var img = document.createElement('img')
        img.src = from[i].toDataURL()
        img.width = from[i].width
        img.height = from[i].height
        to[i].replaceWith(img)
      } catch (e) {}
    }
    Array.from(clone.getElementsByTagName('script')).forEach(function (s) { s.remove() })
    clone.style.minHeight = H + 'px'
    clone.style.background = bg
    clone.style.colorScheme = scheme
    var c = document.createElement('canvas')
    c.width = OUT_W
    c.height = OUT_H
    var x = c.getContext('2d', { willReadFrequently: true })
    function draw(pic) {
      x.setTransform(1, 0, 0, 1, 0, 0)
      x.fillStyle = bg
      x.fillRect(0, 0, OUT_W, OUT_H)
      x.scale(OUT_W / W, OUT_H / H)
      x.drawImage(pic, 0, 0)
      return x.getImageData(0, 0, OUT_W, OUT_H).data
    }
    function send() {
      var url = c.toDataURL('image/png')
      post({ kind: 'preview', png: url.slice(url.indexOf(',') + 1) })
    }
    var whole = picture(clone, scheme)
    if (!held.length) return whole.then(draw).then(send)
    held.forEach(function (h) { h.copy.style.setProperty('object-position', '-99999px 0', 'important') })
    return Promise.all([whole, picture(clone, scheme)]).then(function (pics) {
      var bare = draw(pics[1]), until = performance.now() + IMAGES_MS
      function again() {
        var now = draw(pics[0])
        var missing = held.some(function (h) { return sameIn(h, now, bare) })
        if (missing && performance.now() < until) requestAnimationFrame(again)
        else send()
      }
      again()
    })
  }
  function start() {
    Promise.resolve().then(capture).catch(function () { post({ kind: 'preview', png: null }) })
  }
  function later() {
    var fonts = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()
    fonts.then(function () { requestAnimationFrame(function () { requestAnimationFrame(start) }) })
  }
  if (document.readyState === 'complete') later()
  else window.addEventListener('load', later)
})()`

export const withFirst = (html: string, first: string): string => `<!doctype html>${first}${html.replace(/^\uFEFF/, '')}`

export function withLinkRelay(html: string): string {
  return withFirst(html, `<script>${LINK_RELAY_SCRIPT}</script>`)
}

export function captureOnly(html: string, nonce: string): string {
  const policy = `<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-${nonce}'">`
  return `${withFirst(html, policy)}<script nonce="${nonce}">${CAPTURE_SCRIPT}</script>`
}
