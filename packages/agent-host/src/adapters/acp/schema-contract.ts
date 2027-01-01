import { z } from 'zod'
import { KNOWN_UPDATES } from './known-updates.js'

export const ACP_METHODS = [
  'initialize',
  'authenticate',
  'session/new',
  'session/load',
  'session/resume',
  'session/list',
  'session/prompt',
  'session/cancel',
  'session/close',
  'session/update',
  'session/request_permission',
  'session/set_config_option',
  'elicitation/create',
  '$/cancel_request',
] as const

export const ACP_UPDATE_KINDS: readonly string[] = [...KNOWN_UPDATES].filter((name) => !name.includes('/'))

export const ACP_FIELDS: Readonly<Record<string, readonly string[]>> = {
  ListSessionsRequest: ['cwd', 'cursor'],
  ListSessionsResponse: ['sessions', 'nextCursor'],
  SessionInfo: ['sessionId', 'cwd', 'title', 'updatedAt'],
  SessionCapabilities: ['list'],
  CreateElicitationRequest: ['message'],
  CancelRequestNotification: ['requestId'],
  ElicitationFormMode: ['requestedSchema'],
  StringPropertySchema: ['title', 'description', 'oneOf'],
}

export function missingFields(schema: unknown): string[] {
  const defs = z.looseObject({ $defs: z.record(z.string(), z.looseObject({ properties: z.record(z.string(), z.unknown()).optional() })) }).safeParse(schema)
  const has = (frame: string, field: string) => defs.success && defs.data.$defs[frame]?.properties?.[field] !== undefined
  return Object.entries(ACP_FIELDS).flatMap(([frame, fields]) => fields.filter((f) => !has(frame, f)).map((f) => `${frame}.${f}`))
}

export function missingFromSchema(schemaText: string): string[] {
  const declared = (key: string) => new Set([...schemaText.matchAll(new RegExp(`"${key}"\\s*:\\s*"([^"]*)"`, 'g'))].map((m) => m[1]))
  const [methods, kinds] = [declared('x-method'), declared('const')]
  return [...ACP_METHODS.filter((m) => !methods.has(m)), ...ACP_UPDATE_KINDS.filter((k) => !kinds.has(k))]
}
