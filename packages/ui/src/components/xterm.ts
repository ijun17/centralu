import { errorMessage } from '@cc/protocol/client'
import { Terminal as Xterm, type ITerminalOptions } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import type { Platform } from '@cc/platform/ports'
import { useStore } from '../store/store.js'
import { registerTerminalHttpLinks } from './terminalLinks.js'
import { followTheme, terminalStyle } from './terminalTheme.js'

type XtermAttachment = {
  onSize?: (cols: number, rows: number) => void
  dispose?: () => void
}

export type XtermAttach = (term: Xterm, fit: () => void) => XtermAttachment

export function mountXterm(
  el: HTMLElement,
  platform: Platform,
  kind: 'shell' | 'log',
  options: ITerminalOptions,
  attach: XtermAttach,
): () => void {
  const term = new Xterm({
    ...terminalStyle(el, kind),
    ...options,
    allowProposedApi: true,
  })
  const fitAddon = new FitAddon()
  term.loadAddon(fitAddon)
  term.open(el)

  const fit = () => {
    try {
      fitAddon.fit()
    } catch {}
  }
  let attachment: XtermAttachment = {}
  const lastDims = { cols: 0, rows: 0 }
  const syncSize = () => {
    fit()
    const { cols, rows } = term
    if (cols < 2 || rows < 2) return
    if (cols === lastDims.cols && rows === lastDims.rows) return
    lastDims.cols = cols
    lastDims.rows = rows
    attachment.onSize?.(cols, rows)
  }

  const unfollow = followTheme(term, el, kind, syncSize)
  const links = registerTerminalHttpLinks(term, (url) => {
    void platform.system
      .openUrl(url)
      .catch((e) => useStore.getState().setToast(`Could not open ${url}: ${errorMessage(e)}`))
  })

  attachment = attach(term, fit)
  syncSize()

  let pending = 0
  const ro = new ResizeObserver(() => {
    cancelAnimationFrame(pending)
    pending = requestAnimationFrame(syncSize)
  })
  ro.observe(el)

  return () => {
    cancelAnimationFrame(pending)
    ro.disconnect()
    attachment.dispose?.()
    unfollow()
    links.dispose()
    term.dispose()
  }
}
