import { APP_DRAG_NOTIFICATION, APP_DRAG_TEXT_MAX, INTERNAL_DRAG_MIME } from '@cc/protocol'

export const MARK_DRAGS = `window.addEventListener('dragstart', function (e) {
    var picked = getSelection()
    var dragged = !picked.isCollapsed && picked.containsNode(e.target, true) ? picked.getRangeAt(0).cloneContents() : e.target
    var picture = 'img, svg, input[type=image], object, embed'
    var hasPicture = (dragged.matches && dragged.matches(picture)) || (dragged.querySelector && dragged.querySelector(picture))
    if (e.dataTransfer && hasPicture) e.dataTransfer.setData('${INTERNAL_DRAG_MIME}', '1')
  }, true)`

export const DRAG_RELAY_SCRIPT = `(function () {
  'use strict'
  ${MARK_DRAGS}
  var METHOD = ${JSON.stringify(APP_DRAG_NOTIFICATION)}
  var MAX = ${APP_DRAG_TEXT_MAX}
  var open = false
  function post(params) {
    try { window.parent.postMessage({ jsonrpc: '2.0', method: METHOD, params: params }, '*') } catch (e) {}
  }
  function read(dt, type) {
    try { return String(dt.getData(type) || '').slice(0, MAX) } catch (e) { return '' }
  }
  window.addEventListener('dragstart', function (e) {
    open = false
    if (e.defaultPrevented || !e.dataTransfer) return
    var uri = read(e.dataTransfer, 'text/uri-list')
    var text = read(e.dataTransfer, 'text/plain')
    if (!uri && !text) return
    open = true
    post({ phase: 'start', uri: uri, text: text })
  })
  window.addEventListener('dragend', function (e) {
    if (!open) return
    open = false
    post({ phase: 'end', x: e.clientX, y: e.clientY, width: window.innerWidth, height: window.innerHeight })
  })
})()`

export function withScript(html: string, script: string): string {
  const tag = `<script>${script}</script>`
  const at = html.toLowerCase().lastIndexOf('</body>')
  return at === -1 ? `${html}${tag}` : `${html.slice(0, at)}${tag}${html.slice(at)}`
}

export function withDragRelay(html: string): string {
  return withScript(html, DRAG_RELAY_SCRIPT)
}
