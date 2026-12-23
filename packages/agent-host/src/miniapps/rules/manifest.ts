import { z } from 'zod'
import { GRID_SPAN_MAX, HookPoint, appIdProblemText, newAppIdProblem, serverNameProblem, type GridSpan } from '@cc/protocol'
import { HOST_CAPABILITIES, isHostCapability } from './capabilities.js'

export const MANIFEST_FILE = 'centralu.miniapp.json'
export const OLD_MANIFEST_FILE = 'centralu.app.json'
export const MANIFEST_FILES = [MANIFEST_FILE, OLD_MANIFEST_FILE] as const

export const MANIFEST_VERSION = 1

export const MAX_MANIFEST_BYTES = 64 * 1024

export const MAX_ICON_BYTES = 64 * 1024

export function toolNameError(name: string): string | null {
  if (name.length === 0) return 'a tool name is empty'
  if (name.includes('__')) return `a tool name cannot contain "__" (it separates names in a session's tool names): ${name}`
  return null
}

const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/
const RESERVED_ENV_PREFIXES = ['CENTRALU_', 'CC_'] as const

const HOST_CAPABILITY = /^[a-z][a-z0-9_.-]{0,63}$/

const AGENT_TOOL = /^[a-z][a-z0-9-]{0,31}$/

export function miniappIdRefusal(id: string, reservedIds: readonly string[], { newName = false } = {}): string | null {
  const problem = newName ? newAppIdProblem(id, reservedIds) : (serverNameProblem(id) ?? (reservedIds.includes(id) ? 'builtin' : null))
  return problem && appIdProblemText(id, problem)
}

const miniappIdField = z.string().superRefine((id, ctx) => {
  const refusal = miniappIdRefusal(id, [])
  if (refusal) ctx.addIssue({ code: 'custom', message: refusal })
})

const toolNameField = z.string().superRefine((name, ctx) => {
  const err = toolNameError(name)
  if (err) ctx.addIssue({ code: 'custom', message: err })
})

const secretNameField = z.string().superRefine((name, ctx) => {
  if (!SECRET_NAME.test(name)) {
    ctx.addIssue({ code: 'custom', message: `a secret name must be an environment variable name (capital letters, digits and underscores): ${name}` })
  } else if (RESERVED_ENV_PREFIXES.some((p) => name.startsWith(p))) {
    ctx.addIssue({ code: 'custom', message: `names starting with ${RESERVED_ENV_PREFIXES.join(' or ')} are Centralu's own: ${name}` })
  }
})

const VIEW_ORIGINS = ['opaque', 'app'] as const
const VIEW_KEYS = ['origin', 'span'] as const
const SPAN_KEYS = ['cols', 'rows'] as const

function readViewSpan(raw: unknown): { span?: GridSpan; warning?: string } {
  if (raw === undefined) return {}
  const v = raw as { cols?: unknown; rows?: unknown }
  const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n)
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || !whole(v.cols) || !whole(v.rows)) {
    return { warning: `view.span: not a span, ignored — write two whole numbers of grid cells, like { "cols": 2, "rows": 1 }` }
  }
  const clamp = (n: number) => Math.min(GRID_SPAN_MAX, Math.max(1, n))
  const span = { cols: clamp(v.cols), rows: clamp(v.rows) }
  if (span.cols === v.cols && span.rows === v.rows) return { span }
  return { span, warning: `view.span: each side is 1 to ${GRID_SPAN_MAX} cells — read as ${span.cols} × ${span.rows}` }
}

const USES_KEYS = ['agent', 'miniapps', 'apps', 'host', 'background', 'notices', 'hooks'] as const
const SERVER_KEYS = ['command', 'args'] as const

const ManifestSchema = z.object({
  manifestVersion: z.number().superRefine((v, ctx) => {
    if (v !== MANIFEST_VERSION) {
      ctx.addIssue({
        code: 'custom',
        message: `this Centralu reads manifestVersion ${MANIFEST_VERSION} only (got ${v}) — update Centralu, or ask whoever made the mini app for a version this Centralu reads`,
      })
    }
  }),
  id: miniappIdField,
  name: z.string().trim().min(1).max(80),
  version: z.string().trim().min(1).max(64),
  description: z.string().trim().min(1).max(2000),
  server: z.object({
    command: z.string().trim().min(1),
    args: z.array(z.string()).default([]),
  }),
  home: toolNameField.optional(),
  icon: z.string().trim().min(1).optional().catch(undefined),
  uses: z
    .object({
      agent: z
        .union([
          z.boolean(),
          z.array(
            z.string().superRefine((t, ctx) => {
              if (!AGENT_TOOL.test(t)) ctx.addIssue({ code: 'custom', message: `not the shape of an agent tool name (for example "claude", "codex"): ${t}` })
            }),
          ),
        ])
        .optional(),
      miniapps: z.array(miniappIdField).optional(),
      apps: z.array(miniappIdField).optional(),
      host: z
        .array(
          z.string().superRefine((h, ctx) => {
            if (!HOST_CAPABILITY.test(h)) ctx.addIssue({ code: 'custom', message: `not the shape of a host capability name: ${h}` })
          }),
        )
        .optional(),
      background: z.string().trim().min(1).max(200).optional(),
      notices: z.boolean().optional(),
      hooks: z.record(z.string(), toolNameField).optional(),
    })
    .default({})
    .transform(({ miniapps, ...uses }) => (miniapps ? { ...uses, apps: miniapps } : uses)),
  secrets: z.array(secretNameField).optional(),
  view: z
    .object({
      origin: z.enum(VIEW_ORIGINS).default('opaque'),
      span: z
        .unknown()
        .optional()
        .transform((v) => readViewSpan(v).span),
    })
    .optional(),
})

export type MiniappManifest = z.infer<typeof ManifestSchema>

export type ManifestResult =
  | { ok: true; manifest: MiniappManifest; warnings: string[] }
  | { ok: false; error: string; warnings: string[] }

export function parseManifest(text: string, file: string = MANIFEST_FILE): ManifestResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (e) {
    return { ok: false, error: `${file} is not JSON: ${(e as Error).message}`, warnings: [] }
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `${file} must be a JSON object`, warnings: [] }
  }
  const warnings = unknownFields(raw as Record<string, unknown>)
  const view = (raw as { view?: unknown }).view
  const spanWarning = view && typeof view === 'object' ? readViewSpan((view as { span?: unknown }).span).warning : undefined
  if (spanWarning) warnings.push(spanWarning)
  const parsed = ManifestSchema.safeParse(raw, { reportInput: true })
  if (parsed.success && 'icon' in raw && parsed.data.icon === undefined) warnings.push('icon: not a file name, ignored — write the path of an image in this folder, like "icon.png"')
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map(describeIssue).join('; '), warnings }
  }
  for (const h of parsed.data.uses.host ?? []) {
    if (!isHostCapability(h)) warnings.push(`uses.host: Centralu has no capability "${h}" — it can give: ${HOST_CAPABILITIES.join(', ')} (asking for it is refused)`)
  }
  for (const point of Object.keys(parsed.data.uses.hooks ?? {})) {
    if (!HookPoint.safeParse(point).success) warnings.push(`uses.hooks: Centralu has no hook point "${point}", ignored — it has: ${HookPoint.options.join(', ')}`)
  }
  return { ok: true, manifest: parsed.data, warnings }
}

const TOP_KEYS = Object.keys(ManifestSchema.shape)

function unknownFields(raw: Record<string, unknown>): string[] {
  const out: string[] = []
  const check = (obj: unknown, known: readonly string[], prefix: string) => {
    if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return
    for (const k of Object.keys(obj)) {
      if (!known.includes(k)) out.push(`unknown field, ignored: ${prefix}${k}`)
    }
  }
  check(raw, TOP_KEYS, '')
  check(raw.server, SERVER_KEYS, 'server.')
  check(raw.uses, USES_KEYS, 'uses.')
  check(raw.view, VIEW_KEYS, 'view.')
  check((raw.view as { span?: unknown } | undefined)?.span, SPAN_KEYS, 'view.span.')
  return out
}

function describeIssue(issue: z.core.$ZodIssue): string {
  const path = issue.path.map(String).join('.') || '(the whole file)'
  if (issue.code === 'invalid_type' && issue.input === undefined) return `${path}: missing`
  return `${path}: ${issue.message}`
}
