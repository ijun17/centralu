export const VIEW_MIME_TYPE = 'text/html;profile=mcp-app'

export function isViewMimeType(mimeType: unknown): boolean {
  return typeof mimeType === 'string' && mimeType.replace(/\s+/g, '').toLowerCase() === VIEW_MIME_TYPE
}

export function viewHtmlOf(item: { text?: unknown; blob?: unknown }): string | null {
  if (typeof item.text === 'string') return item.text
  if (typeof item.blob === 'string') return Buffer.from(item.blob, 'base64').toString('utf8')
  return null
}
