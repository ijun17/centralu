import { z } from 'zod'
import { GitSource } from './git.js'
import { PermissionPreset } from './presets.js'
import { AgentDifficulty } from './tools.js'
import { trimmed } from '../tolerant.js'

export const APPROVAL_GONE = 'That approval request is already gone. Your answer was not used.'

export const ApprovalDecision = z.enum(['allow', 'deny', 'always'])
export type ApprovalDecision = z.infer<typeof ApprovalDecision>

export const ApprovalScope = z.enum(['session', 'project'])
export type ApprovalScope = z.infer<typeof ApprovalScope>

const ApprovalDetailKinds = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('command'),
    command: z.string(),
    cwd: z.string(),
    reason: z.string().optional(),
    network: z.object({ host: z.string(), protocol: z.string() }).optional(),
    stdin: z.boolean().optional(),
    unsandboxed: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('file_edit'),
    path: z.string(),
    diffPreview: z.string(),
    multi: z.boolean().default(false),
    change: z.enum(['add', 'update', 'delete', 'move']).optional(),
    movePath: z.string().optional(),
  }),
  z.object({ kind: z.literal('other'), raw: z.string(), about: z.string().optional() }),
  z.object({
    kind: z.literal('project_access'),
    from: z.object({ id: z.string(), name: z.string() }),
    to: z.object({
      id: z.string(),
      name: z.string(),
      trusted: z.boolean().optional(),
      machine: z.string().optional(),
    }),
    text: z.string(),
    app: z.object({ appId: z.string(), name: z.string() }).optional(),
  }),
  z.object({
    kind: z.literal('agent_start'),
    project: z.object({ id: z.string(), name: z.string() }),
    tool: z.string(),
    model: z.string().optional(),
    difficulty: AgentDifficulty.optional(),
    preset: PermissionPreset,
    worktree: z.object({ branch: z.string() }).optional(),
    text: z.string(),
    name: z.string().optional(),
    machine: z.string().optional(),
    autoWithheld: z.enum(['machine_off']).optional(),
  }),
  z.object({
    kind: z.literal('centralu_update'),
    action: z.enum(['check', 'install']),
  }),
  z.object({
    kind: z.literal('project_create'),
    name: z.string(),
    path: z.string(),
    source: GitSource.optional(),
    machine: z.string().optional(),
  }),
  z.object({
    kind: z.literal('project_add'),
    name: z.string(),
    path: z.string(),
    machine: z.string().optional(),
    exists: z.boolean(),
    folder: z.boolean(),
    git: z.boolean(),
    origin: z.string().nullable(),
    text: z.string(),
  }),
])

export const ApprovalDetail = ApprovalDetailKinds.catch((ctx) => unknownApprovalCard(ctx.value))
export type ApprovalDetail = z.infer<typeof ApprovalDetailKinds>

export const UNKNOWN_CARD = 'unknown_card'

export const UNKNOWN_CARD_NOTE =
  'A newer Centralu may have sent it. Allow it only if you know what it asks; updating Centralu shows it in full.'

export const UNREADABLE_CARD_NOTE =
  'It may come from a newer Centralu, or be malformed. Allow it only if you know what it asks.'

const quoted = (v: unknown, max = 500): string => {
  const cut = (t: string) => (t.length > max ? `${t.slice(0, max)}…` : t)
  return typeof v === 'string' ? JSON.stringify(cut(v)) : cut(JSON.stringify(v) ?? String(v))
}
const isObject = (v: unknown): v is Record<PropertyKey, unknown> => typeof v === 'object' && v !== null
const nameOf = (v: unknown): string | undefined => (isObject(v) ? trimmed(v.name) : undefined)

function unknownApprovalCard(raw: unknown): ApprovalDetail {
  const card: Record<PropertyKey, unknown> = isObject(raw) ? raw : {}
  const kind = trimmed(card.kind)?.slice(0, 60)
  const branch = kind ? ApprovalDetailKinds.options.find((o) => o.shape.kind.value === kind) : undefined
  const lines: string[] = []
  let problems = ''
  if (branch) {
    const parsed = branch.safeParse(raw)
    problems = (parsed.error?.issues ?? [])
      .slice(0, 3)
      .map((issue) => {
        const value = issue.path.reduce<unknown>((at, key) => (isObject(at) ? at[key] : undefined), raw)
        return `${issue.path.join('.') || 'the card'}: ${value === undefined ? 'missing' : quoted(value, 60)}`
      })
      .join(', ')
    lines.push(
      `Centralu cannot show this question as it should: a "${kind}" question with something this window cannot read (${problems || 'its shape'}).`,
    )
  } else {
    problems = kind ? `kind ${quoted(kind, 60)}` : 'no kind'
    lines.push(
      kind
        ? `Centralu cannot show this question: it is of a kind this window does not know (${quoted(kind, 60)}).`
        : 'Centralu cannot show this question: it does not say what kind it is.',
    )
  }
  const from = nameOf(card.from)
  const to = nameOf(card.to)
  if (from || to)
    lines.push(
      `It reaches from project ${from ? quoted(from, 80) : '(unnamed)'} to project ${to ? quoted(to, 80) : '(unnamed)'}.`,
    )
  const named = [
    nameOf(card.project) && `project ${quoted(nameOf(card.project), 80)}`,
    nameOf(card.app) && `mini app ${quoted(nameOf(card.app), 80)}`,
    trimmed(card.machine) && `machine ${quoted(trimmed(card.machine), 80)}`,
  ].filter(Boolean)
  if (named.length) lines.push(`It names ${named.join(', ')}.`)
  for (const [key, label] of [
    ['text', 'Its text'],
    ['raw', 'Its text'],
    ['command', 'The command'],
    ['path', 'The file'],
  ] as const) {
    const v = trimmed(card[key])
    if (v) lines.push(`${label}, as the request gives it (not checked by Centralu): ${quoted(v)}`)
  }
  lines.push(branch ? UNREADABLE_CARD_NOTE : UNKNOWN_CARD_NOTE)
  console.warn(
    `[centralu] an approval card did not read and is shown as a fallback: ${kind ?? '(no kind)'}${problems ? ` (${problems})` : ''}`,
  )
  return { kind: 'other', raw: lines.join('\n'), about: UNKNOWN_CARD }
}

export function isUnknownCard(d: ApprovalDetail): boolean {
  return d.kind === 'other' && d.about === UNKNOWN_CARD
}

export const NO_PATH = '(no path)'

export const CENTRALU_APPLY = 'centralu_apply'

export const CENTRALU_APPLY_QUESTION =
  'Allow this session to apply the installed Centralu update? The window relaunches into it and the agent host restarts: ' +
  'running turns in every session, this one included, stop and go on once it is back, each told to check what already ' +
  'happened. Open terminals and Run commands start again; a waiting approval or question is asked again.'

export function isCentraluApply(d: ApprovalDetail): boolean {
  return d.kind === 'other' && d.about === CENTRALU_APPLY
}

export const SESSION_HANDOFF = 'session_handoff'

export function sessionOnlyAlways(d: ApprovalDetail): boolean {
  return (
    d.kind === 'centralu_update' ||
    (d.kind === 'other' && (d.about === CENTRALU_APPLY || d.about === SESSION_HANDOFF))
  )
}

export function projectAddQuestion(d: {
  name: string
  path: string
  machine?: string
  git: boolean
  origin: string | null
}): string {
  const where = d.machine ? `${d.path} on ${d.machine}` : d.path
  const repo = d.git
    ? d.origin
      ? `a git repository (origin ${d.origin})`
      : 'a git repository with no origin'
    : 'not a git repository'
  return `Add the existing folder ${where} as the project ${d.name}? It is ${repo}.`
}

export const MACHINE_CHANGE = 'machine_change'

export function isMachineChange(d: ApprovalDetail): boolean {
  return d.kind === 'other' && d.about === MACHINE_CHANGE
}

export const ASSISTANT_CHANGE = 'assistant_change'

export function isAssistantChange(d: ApprovalDetail): boolean {
  return d.kind === 'other' && d.about === ASSISTANT_CHANGE
}

export const APP_CALL = 'app_call'

export function isAppCall(d: ApprovalDetail): boolean {
  return d.kind === 'other' && d.about === APP_CALL
}
