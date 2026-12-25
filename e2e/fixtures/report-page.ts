import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Page } from '@playwright/test'
import { opaquePage } from '../../packages/agent-host/src/miniapps/views/opaque-page.js'

const HTML = 'text/html; charset=utf-8'

export type ShownMode = 'dark' | 'light'

export async function serveReportPage(page: Page, documentOf: (capture: boolean, mode: ShownMode) => string): Promise<void> {
  await page.route(/\/served-(report|capture)\/(dark|light)\/(document)?$/, async (route) => {
    const url = new URL(route.request().url())
    const isDocument = url.pathname.endsWith('/document')
    const served = opaquePage(isDocument ? url.href : `${url.href}document`, url.origin)
    await route.fulfill({
      contentType: HTML,
      headers: { 'Content-Security-Policy': isDocument ? served.documentCsp : served.csp },
      body: isDocument ? documentOf(url.pathname.startsWith('/served-capture/'), url.pathname.includes('/dark/') ? 'dark' : 'light') : served.body,
    })
  })
  await page.evaluate(() => {
    ;(window as any).__mock.reports.frame = async ({ capture, mode }: { capture?: boolean; mode?: string }) => ({ url: `${location.origin}/served-${capture ? 'capture' : 'report'}/${mode}/`, refused: null })
  })
}

export async function startReportServer(hostOrigin: string, answer: (res: ServerResponse) => void): Promise<{ url: string; asked: string[]; close(): void }> {
  const asked: string[] = []
  const server = createServer((req, res) => {
    const path = req.url ?? ''
    asked.push(path)
    const served = opaquePage(`${url}document`, hostOrigin)
    res.writeHead(200, { 'Content-Type': HTML, 'Content-Security-Policy': path === '/document' ? served.documentCsp : served.csp })
    if (path === '/document') answer(res)
    else res.end(served.body)
  })
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  return {
    url,
    asked,
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}
