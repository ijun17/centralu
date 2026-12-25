import { isIP } from 'node:net'
import { isThisMachineHost } from '../../transport/this-machine.js'

export type ViewCspDomains = {
  connectDomains?: string[]
  resourceDomains?: string[]
  frameDomains?: string[]
  baseUriDomains?: string[]
}

export type ViewPermissions = {
  camera?: object
  microphone?: object
  geolocation?: object
  clipboardWrite?: object
}

const SOURCE = /^(https?|wss?):\/\/(\*\.)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?::(\d{1,5}|\*))?(\/[a-z0-9._~%/-]*)?$/i

function canonicalSource(source: string): string | null {
  const match = SOURCE.exec(source)
  if (!match) return null
  const [, rawScheme, wildcard = '', rawHost, rawPort, rawPath = ''] = match
  if (!rawScheme || !rawHost) return null

  const scheme = rawScheme.toLowerCase()
  const probePort = rawPort === '*' ? '1' : rawPort
  let parsed: URL
  try {
    parsed = new URL(`${scheme}://${rawHost}${probePort ? `:${probePort}` : ''}${rawPath}`)
  } catch {
    return null
  }

  const host = parsed.hostname.toLowerCase()
  if (isThisMachineHost(host) || (wildcard && isIP(host) !== 0)) return null

  const port = rawPort ? `:${rawPort === '*' ? '*' : Number(rawPort)}` : ''
  const path = rawPath ? parsed.pathname : ''
  return `${scheme}://${wildcard}${host}${port}${path}`
}

export function sanitizeDomains(list: unknown): { kept: string[]; dropped: string[] } {
  const kept: string[] = []
  const dropped: string[] = []
  if (!Array.isArray(list)) return { kept, dropped }
  for (const item of list) {
    const canonical = typeof item === 'string' ? canonicalSource(item) : null
    if (canonical) {
      if (!kept.includes(canonical)) kept.push(canonical)
      continue
    }
    dropped.push(typeof item === 'string' ? item : JSON.stringify(item))
  }
  return { kept, dropped }
}

export type ApprovedCsp = {
  policy: string
  approved: Required<ViewCspDomains>
  dropped: string[]
}

export function buildViewCsp(csp: ViewCspDomains | undefined): ApprovedCsp {
  const connect = sanitizeDomains(csp?.connectDomains)
  const resource = sanitizeDomains(csp?.resourceDomains)
  const frame = sanitizeDomains(csp?.frameDomains)
  const base = sanitizeDomains(csp?.baseUriDomains)
  const r = resource.kept.join(' ')
  const join = (...parts: string[]) => parts.filter(Boolean).join(' ')
  const policy = [
    "default-src 'none'",
    `script-src ${join("'unsafe-inline'", r)}`,
    `style-src ${join("'unsafe-inline'", r)}`,
    `img-src ${join('data: blob:', r)}`,
    `font-src ${join('data:', r)}`,
    `media-src ${join('data: blob:', r)}`,
    `worker-src ${join('blob:', r)}`,
    `connect-src ${connect.kept.length ? connect.kept.join(' ') : "'none'"}`,
    `frame-src ${frame.kept.length ? frame.kept.join(' ') : "'none'"}`,
    "form-action 'none'",
    "object-src 'none'",
    `base-uri ${base.kept.length ? base.kept.join(' ') : "'self'"}`,
  ].join('; ')
  return {
    policy,
    approved: {
      connectDomains: connect.kept,
      resourceDomains: resource.kept,
      frameDomains: frame.kept,
      baseUriDomains: base.kept,
    },
    dropped: [...connect.dropped, ...resource.dropped, ...frame.dropped, ...base.dropped],
  }
}

export function buildFrameCsp(scripts: string, framed: string): string {
  return [
    "default-src 'none'",
    `script-src ${scripts}`,
    "style-src 'unsafe-inline'",
    `frame-src ${framed}`,
    "form-action 'none'",
    "object-src 'none'",
    "base-uri 'none'",
  ].join('; ')
}

export const buildProxyCsp = (scriptHash: string, appOrigin: string): string => buildFrameCsp(`'${scriptHash}'`, appOrigin)

export function allowAttribute(permissions: ViewPermissions | undefined): string {
  if (!permissions || typeof permissions !== 'object') return ''
  const out: string[] = []
  if (permissions.camera) out.push('camera')
  if (permissions.microphone) out.push('microphone')
  if (permissions.geolocation) out.push('geolocation')
  if (permissions.clipboardWrite) out.push('clipboard-write')
  return out.join('; ')
}

export function approvedPermissions(permissions: ViewPermissions | undefined): ViewPermissions {
  const out: ViewPermissions = {}
  if (!permissions || typeof permissions !== 'object') return out
  if (permissions.camera) out.camera = {}
  if (permissions.microphone) out.microphone = {}
  if (permissions.geolocation) out.geolocation = {}
  if (permissions.clipboardWrite) out.clipboardWrite = {}
  return out
}
