import { randomBytes } from 'node:crypto'
import type { HttpResponse } from '../transport/http.js'
import { forPrint } from './print-script.js'
import { captureOnly, withLinkRelay } from './report-scripts.js'
import { inMode, type ReportMode } from './report-styles.js'

export type ServedPage = { csp: string; body: string; documentCsp: string }

export type ShownLook = { mode?: ReportMode; print?: boolean }

type Shown = ShownLook & { capture: boolean }

function htmlAnswer(body: string, csp: string): HttpResponse {
  return { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp, 'Cache-Control': 'no-store' }, body }
}

function documentHtml(written: string, { capture, mode, print }: Shown): string {
  const settled = mode ?? (capture ? 'dark' : null)
  const html = settled ? inMode(written, settled) : written
  if (print) return forPrint(html)
  return capture ? captureOnly(html, randomBytes(16).toString('hex')) : withLinkRelay(html)
}

export const pageAnswer = ({ body, csp }: ServedPage): HttpResponse => htmlAnswer(body, csp)

export const documentAnswer = ({ documentCsp }: ServedPage, written: string, shown: Shown): HttpResponse => htmlAnswer(documentHtml(written, shown), documentCsp)
