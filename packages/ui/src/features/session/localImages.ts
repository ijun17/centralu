import type { Platform } from '@cc/platform/ports'

export function localImagePath(src: string): string | null {
  const s = src.trim()
  if (!s || s.startsWith('//')) return null
  if (/^[a-z][a-z0-9+.-]+:/i.test(s) && !/^file:/i.test(s)) return null
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

export const replyImageKey = (sessionId: string, path: string) => `reply\u0000${sessionId}\u0000${path}`
export const readReplyImage = (platform: Platform, sessionId: string, path: string) => platform.messages.image({ sessionId, path })
