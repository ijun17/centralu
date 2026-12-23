import type { ViewCspDomains, ViewPermissions } from './csp.js'

export const VIEW_MIME_TYPE = 'text/html;profile=mcp-app'

export type ViewDocument = {
  html: string
  csp?: ViewCspDomains
  permissions?: ViewPermissions
}

type Content = {
  uri?: unknown
  mimeType?: unknown
  text?: unknown
  blob?: unknown
  _meta?: { ui?: { csp?: unknown; permissions?: unknown } }
}

export function isViewMimeType(mimeType: unknown): boolean {
  return typeof mimeType === 'string' && mimeType.replace(/\s+/g, '').toLowerCase() === VIEW_MIME_TYPE
}

export function viewHtmlOf(item: Pick<Content, 'text' | 'blob'>): string | null {
  if (typeof item.text === 'string') return item.text
  if (typeof item.blob === 'string') return Buffer.from(item.blob, 'base64').toString('utf8')
  return null
}

export function viewDocumentFromResource(result: unknown, uri: string): ViewDocument {
  const contents = (result as { contents?: unknown } | null)?.contents
  if (!Array.isArray(contents) || contents.length === 0) throw new Error(`${uri}: the mini app returned no content for this view`)
  const item = (contents.find((c: Content) => c?.uri === uri) ?? contents[0]) as Content
  if (!isViewMimeType(item.mimeType)) {
    throw new Error(`${uri}: not a mini app view (mimeType ${JSON.stringify(item.mimeType ?? null)}, expected ${VIEW_MIME_TYPE})`)
  }
  const html = viewHtmlOf(item)
  if (html === null) throw new Error(`${uri}: the view has neither text nor blob`)
  const ui = item._meta?.ui
  const csp = ui?.csp && typeof ui.csp === 'object' ? (ui.csp as ViewCspDomains) : undefined
  const permissions = ui?.permissions && typeof ui.permissions === 'object' ? (ui.permissions as ViewPermissions) : undefined
  return { html, csp, permissions }
}
