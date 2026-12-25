import { withFirst } from './report-scripts.js'
import { atScreenHeight } from './report-styles.js'

const SCREEN_HEIGHT = 800

const PRINT_STYLE = [
  'html,body{height:auto!important}',
  'html{scrollbar-width:none;-webkit-print-color-adjust:exact;print-color-adjust:exact}',
  'pre{white-space:pre-wrap!important;overflow-wrap:anywhere!important}',
  'h1,h2,h3,h4,h5,h6{break-after:avoid}',
  'tr,img,svg,canvas,video,pre{break-inside:avoid}',
].join('')

export const PRINT_SCRIPT = `(function () {
  'use strict'
  var W = 1280, PAGE_MAX = 19200, POINTS = 4, HEADING = 100, QUIET_MS = 300, LONGEST_MS = 5000
  var root = document.documentElement, ask = window.print.bind(window)
  function paper() {
    var none = 'rgba(0, 0, 0, 0)'
    if (getComputedStyle(document.body).backgroundColor === none && getComputedStyle(root).backgroundColor === none) root.style.backgroundColor = 'Canvas'
  }
  function narrow(el) {
    var share = function () { return el.clientWidth / el.scrollWidth }
    el.style.zoom = share()
    el.style.transformOrigin = '0 0'
    if (share() < 1) el.style.transform = 'scale(' + share() + ')'
    el.style.overflow = 'visible'
  }
  function unfold() {
    document.querySelectorAll('details').forEach(function (d) {
      d.removeAttribute('name')
      d.open = true
    })
    document.querySelectorAll('body *').forEach(function (el) {
      var s = getComputedStyle(el)
      if (/auto|scroll/.test(s.overflowY) && el.scrollHeight > el.clientHeight) { el.style.maxHeight = 'none'; el.style.height = 'auto' }
      if (/auto|scroll/.test(s.overflowX) && el.scrollWidth > el.clientWidth) narrow(el)
    })
  }
  function contentHeight() {
    var height = Math.ceil(root.getBoundingClientRect().height), screen = root.clientHeight
    if (root.scrollHeight > screen) return Math.max(height, root.scrollHeight)
    document.querySelectorAll('body *').forEach(function (el) { height = Math.max(height, Math.min(screen, Math.ceil(el.getBoundingClientRect().bottom))) })
    return height
  }
  function pageHeight() {
    var height = contentHeight(), spare = 0, pages = 0, page
    document.querySelectorAll('tr,img,svg,canvas,video,pre').forEach(function (el) {
      var h = el.getBoundingClientRect().height
      if (h < PAGE_MAX / 2) spare = Math.max(spare, h)
    })
    do {
      pages++
      page = Math.ceil((height + (pages - 1) * (spare + HEADING)) / pages / POINTS) * POINTS
    } while (page > PAGE_MAX)
    return page
  }
  function print() {
    var size = document.createElement('style')
    size.textContent = '@page{size:' + W + 'px ' + pageHeight() + 'px;margin:0}'
    root.appendChild(size)
    ask()
  }
  function whenStill(then) {
    var until = performance.now() + LONGEST_MS, sizes = new ResizeObserver(moved), timer
    function moved() {
      clearTimeout(timer)
      if (window.innerWidth) timer = setTimeout(function () {
        sizes.disconnect()
        window.removeEventListener('resize', moved)
        then()
      }, Math.max(0, Math.min(QUIET_MS, until - performance.now())))
    }
    window.addEventListener('resize', moved)
    sizes.observe(root)
    sizes.observe(document.body)
  }
  window.addEventListener('load', function () {
    var images = Array.from(document.images, function (img) {
      img.loading = 'eager'
      return img.decode().catch(function () {})
    })
    Promise.all(images.concat(document.fonts.ready)).then(function () {
      whenStill(function () {
        paper()
        unfold()
        whenStill(print)
      })
    })
  })
})()`

export function forPrint(html: string): string {
  return withFirst(atScreenHeight(html, SCREEN_HEIGHT), `<script>${PRINT_SCRIPT}</script><style>${PRINT_STYLE}</style>`)
}
