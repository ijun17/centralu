import type { z } from 'zod'
import { oneLineText } from '@cc/protocol'
import type { AppToolResult, AppToolSpec, ToolOutput } from '../adapters/contract.js'

export type FlowAnswer = { ok: true; text: string } | { ok: false; error: string }

export function plainQuoted(value: string, max = Infinity): string {
  const cut = value.length > max ? `${value.slice(0, max)}…` : value
  return JSON.stringify(cut).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => {
    const code = c.codePointAt(0) ?? 0
    return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
}

export const cardWithdrawn = (notDone: string, card = 'The card'): string => `${card} was withdrawn before the person answered, so ${notDone}.`

export const cardDenied = (so?: string): string => `The person did not approve it${so ? `, so ${so}` : ''}. Do not ask again unless they tell you to.`

export const questionWithdrawn = (notDone: string): string => `The question to the person was withdrawn before they answered, so ${notDone}.`

export const withoutStop = (text: string): string => text.trim().replace(/\.+$/, '')

export const counted = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

const jsonTypeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)

function issueReasons(i: z.core.$ZodIssue): string[] {
  const at = i.path.join('.')
  const named = (key: string) => [at, key].filter(Boolean).join('.')
  if (i.code === 'unrecognized_keys') return i.keys.map((k) => `${named(k)}: not an argument`)
  const field = at || '(args)'
  if (at && 'input' in i && i.input === undefined) return [`${field}: missing`]
  if (i.code === 'invalid_type') return [`${field}: expected ${i.expected}, got ${jsonTypeOf(i.input)}`]
  if (i.code === 'invalid_value') return [`${field}: expected one of ${i.values.map((v) => JSON.stringify(v)).join(' | ')}`]
  return [`${field}: ${i.message}`]
}

export function issuesText(error: z.ZodError): string {
  return error.issues.flatMap(issueReasons).join('; ')
}

export const wrongArguments = (what: string, issues: string): string => `Wrong arguments for ${what}: ${issues}. Nothing ran.`

const authorLine = (text: string | undefined): string => oneLineText((text ?? '').split('\n')[0]?.trim() ?? '', 200)

function argsOf(t: AppToolSpec): string {
  const props = t.inputSchema.properties
  const required = new Set(Array.isArray(t.inputSchema.required) ? t.inputSchema.required.filter((r): r is string => typeof r === 'string') : [])
  const names = props && typeof props === 'object' && !Array.isArray(props) ? Object.keys(props).map((k) => (required.has(k) ? k : `${k}?`)) : []
  return names.length ? ` {${names.join(', ')}}` : ''
}

export function appToolsText(app: string, tools: readonly AppToolSpec[]): string {
  if (!tools.length) return `${app} lists no tools yet.`
  return tools.map((t) => `- ${t.name}${argsOf(t)}: ${authorLine(t.description)}`).join('\n')
}

export function toolOutputOf(r: AppToolResult): ToolOutput {
  const text = r.content
    .map((c) => (typeof c === 'object' && c !== null && 'type' in c && c.type === 'text' && 'text' in c && typeof c.text === 'string' ? c.text : ''))
    .filter(Boolean)
    .join('\n')
  return { text, content: r.content, isError: r.isError === true, ...(r.structuredContent ? { structuredContent: r.structuredContent } : {}) }
}

export const quittingNow = (centralu = 'Centralu'): string => `${centralu} is restarting or quitting; try again once it is back`

export const NO_AGENT_PICKED = 'No agent is picked yet. Start a session in a project with the agent you want.'

export type Losses = { dirty: boolean; changedFiles: number; more?: boolean; unknown?: boolean; commits?: { count: number; on: 'no_remote' | 'no_branch' } }

export function lossesText(l: Losses): string | null {
  const uncommitted = uncommittedWork(l)
  const commits = l.commits ? `has ${counted(l.commits.count, 'commit')} ${l.commits.on === 'no_remote' ? 'that no remote has' : 'on no branch'}` : null
  const all = [uncommitted, commits].filter(Boolean)
  return all.length ? all.join(' and ') : null
}

export function uncommittedWork(state: Losses): string | null {
  if (state.unknown) return 'may hold uncommitted changes (they could not be read)'
  return state.dirty ? `holds ${state.changedFiles}${state.more ? '+' : ''} uncommitted file${state.changedFiles === 1 ? '' : 's'}` : null
}
