import { wireSegments } from '@cc/protocol/client'

export type FileRef = {
  path: string
  line: number | null
}

const PATH_CHARS = /^[\p{L}\p{M}\p{N}._@+/-]+$/u

const EXTENSION = /\.[A-Za-z][A-Za-z0-9]{0,9}$/

const LOCATION = /^(.*?):(\d+)(?::\d+)?$/
const HASH_LINE = /^L(\d+)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i
const HASH_LINE_SUFFIX = /#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i
const COLON_LINE_SUFFIX = /:\d+(?::\d+)?$/
const SCHEME = /^[a-z][a-z0-9+.-]+:/i
const IMAGE_LINK_EXT = /\.(?:png|jpe?g|gif|webp)$/i

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function tryDecode(href: string): string {
  try {
    return decodeURIComponent(href)
  } catch {
    return href
  }
}

function stripLocalFileScheme(raw: string): string | null {
  if (!/^file:/i.test(raw)) return raw
  if (/^file:\/\/\/[A-Za-z]:(?:[\\/]|%5c)/i.test(raw)) return raw.slice('file:///'.length)
  if (/^file:\/\/localhost\//i.test(raw)) {
    const rest = raw.slice('file://localhost'.length)
    if (/^\/(?:[\\/]|%2f|%5c)/i.test(rest)) return null
    return /^\/[A-Za-z]:(?:[\\/]|%5c)/i.test(rest) ? rest.slice(1) : rest
  }
  if (/^file:\/\/\//i.test(raw)) {
    const rest = raw.slice('file://'.length)
    if (/^\/(?:[\\/]|%2f|%5c)/i.test(rest)) return null
    return rest
  }
  return null
}

function relativeToRoot(body: string, projectRoot: string): string | null {
  if (body === '~' || /^~[\\/]/.test(body)) return null
  if (body.startsWith('//') || body.startsWith('\\\\')) return null
  if (/^[A-Za-z]:(?![\\/])/.test(body)) return null
  const root = projectRoot.replace(/\\/g, '/').replace(/\/+$/, '')
  const normalized = /^[A-Za-z]:[\\/]/.test(body) || projectRoot.includes('\\') ? body.replace(/\\/g, '/') : body
  let path = normalized
  if (path.startsWith('/')) {
    if (!path.startsWith(`${root}/`)) return null
    path = path.slice(root.length + 1)
  } else if (/^[A-Za-z]:\//.test(path)) {
    if (path.length <= root.length || path.slice(0, root.length + 1).toLowerCase() !== `${root.toLowerCase()}/`) {
      return null
    }
    path = path.slice(root.length + 1)
  }
  if (path.startsWith('./')) path = path.slice(2)
  if (!path) return null
  if (!path.includes('/') && path.startsWith('.')) return null
  return path
}

export function parseFileRef(raw: string, projectRoot: string | null): FileRef | null {
  if (!projectRoot) return null

  let body = raw
  let line: number | null = null
  const loc = LOCATION.exec(raw)
  if (loc) {
    body = loc[1] ?? raw
    line = Number(loc[2]) || null
  }

  if (!PATH_CHARS.test(body)) return null
  if (!EXTENSION.test(body)) return null
  if (wireSegments(body).includes('..')) return null

  const path = relativeToRoot(body, projectRoot)
  return path ? { path, line } : null
}

export function parseMarkdownFileRef(rawHref: string, projectRoot: string | null): FileRef | null {
  if (!projectRoot) return null
  const s = rawHref.trim()
  if (!s || s.startsWith('#') || s.startsWith('?') || s.startsWith('//') || s.startsWith('\\\\') || hasControlChar(s)) {
    return null
  }
  const isFileScheme = /^file:/i.test(s)
  if (SCHEME.test(s) && !isFileScheme) return null

  const hashAt = s.indexOf('#')
  const pathPart = hashAt >= 0 ? s.slice(0, hashAt) : s
  const fragment = hashAt >= 0 ? s.slice(hashAt + 1) : ''
  const unschemed = stripLocalFileScheme(pathPart)
  if (!unschemed) return null

  let body = tryDecode(unschemed)
  if (isFileScheme && /^\/[A-Za-z]:[\\/]/.test(body)) body = body.slice(1)
  if (hasControlChar(body) || body.startsWith('//') || body.startsWith('\\\\')) return null
  if (!isFileScheme && SCHEME.test(body)) return null

  let line: number | null = null
  const hashMatch = HASH_LINE.exec(fragment)
  if (hashMatch) line = Number(hashMatch[1]) || null

  if (line === null) {
    const loc = LOCATION.exec(body)
    if (loc) {
      body = loc[1] ?? body
      line = Number(loc[2]) || null
    }
  }

  if (!EXTENSION.test(body)) return null
  if (wireSegments(body.replace(/\\/g, '/')).includes('..')) return null

  const path = relativeToRoot(body, projectRoot)
  return path ? { path, line } : null
}

export function localLinkPath(rawHref: string): string | null {
  const s = rawHref.trim()
  if (!s || s.startsWith('#') || s.startsWith('?') || s.startsWith('//') || s.startsWith('\\\\') || hasControlChar(s)) {
    return null
  }
  if (SCHEME.test(s)) {
    if (!/^file:/i.test(s)) return null
    const unschemed = stripLocalFileScheme(s)
    if (unschemed === null) return null
    const decodedCheck = tryDecode(unschemed)
    if (hasControlChar(decodedCheck) || decodedCheck.startsWith('//') || decodedCheck.startsWith('\\\\')) return null
    return s
  }
  const decoded = tryDecode(s)
  if (
    hasControlChar(decoded) ||
    decoded.startsWith('#') ||
    decoded.startsWith('?') ||
    decoded.startsWith('//') ||
    decoded.startsWith('\\\\') ||
    SCHEME.test(decoded)
  ) {
    return null
  }
  const bare = decoded.replace(HASH_LINE_SUFFIX, '').replace(COLON_LINE_SUFFIX, '')
  const hasNamedExt = EXTENSION.test(bare) && (bare.includes('/') || bare.includes('\\') || !bare.startsWith('.'))
  const looksLikePath =
    decoded.startsWith('/') ||
    decoded.startsWith('~/') ||
    decoded.startsWith('~\\') ||
    decoded.startsWith('./') ||
    decoded.startsWith('../') ||
    /^[A-Za-z]:[\\/]/.test(decoded) ||
    decoded.includes('/') ||
    hasNamedExt
  return looksLikePath ? decoded : null
}

export function isImageLinkPath(written: string): boolean {
  const bare = (/^file:/i.test(written) ? written.replace(/#.*$/, '') : written.replace(HASH_LINE_SUFFIX, '')).replace(
    COLON_LINE_SUFFIX,
    '',
  )
  return IMAGE_LINK_EXT.test(bare)
}

export type TitlePiece = { text: string; ref?: FileRef }

export function titlePieces(title: string, paths: readonly string[] | undefined, projectRoot: string | null): TitlePiece[] {
  const found: { at: number; end: number; ref: FileRef }[] = []
  for (const p of paths ?? []) {
    const ref = parseFileRef(p, projectRoot)
    if (!ref) continue
    const from = found.length > 0 ? found[found.length - 1]!.end : 0
    const at = title.indexOf(p, from)
    if (at < 0) continue
    found.push({ at, end: at + p.length, ref })
  }
  const pieces: TitlePiece[] = []
  let cursor = 0
  for (const f of found) {
    if (f.at > cursor) pieces.push({ text: title.slice(cursor, f.at) })
    pieces.push({ text: title.slice(f.at, f.end), ref: f.ref })
    cursor = f.end
  }
  if (cursor < title.length || pieces.length === 0) pieces.push({ text: title.slice(cursor) })
  return pieces
}
