import { launchesSubagent, type NormalizedEvent, isInputId } from '@cc/protocol'
import type { ExternalSessionSummary, HistoryMessage } from '../contract.js'
import { asObj, finite, isObj, trimmed } from '../../kernel/json-value.js'
import { HISTORY_SESSION, historyEvents, lastLines } from '../history-events.js'
import { cleanTitle, stripInjectedBlocks } from '../history-text.js'
import { deleteWhereverItIs } from './conversation-delete.js'
import { blocksOf, type AssistantBody } from './json.js'
import { assistantEvents, userEvents } from './model-messages.js'
import { ProgressNotes } from './progress-notes.js'
import { toolResultEvent } from '../tool-result.js'
import { isCentraluNote } from '../input-receipts.js'

export const UNSUPPORTED =
  'The installed Claude Code SDK does not support listing past sessions (update the SDK)'

type SdkSessionInfo = {
  sessionId?: unknown
  summary?: unknown
  customTitle?: unknown
  firstPrompt?: unknown
  lastModified?: unknown
  createdAt?: unknown
  gitBranch?: unknown
}
type SdkSessionMessage = { type?: unknown; uuid?: unknown; message?: unknown; origin?: unknown; isQueuedCommand?: unknown }
type SessionApi = {
  listSessions?: (o?: Record<string, unknown>) => Promise<SdkSessionInfo[]>
  getSessionMessages?: (id: string, o?: Record<string, unknown>) => Promise<SdkSessionMessage[]>
  deleteSession?: (id: string, o?: Record<string, unknown>) => Promise<void>
}

let cached: SessionApi | null | undefined

async function sessionApi(): Promise<SessionApi | null> {
  if (cached !== undefined) return cached
  try {
    const mod = (await import('@anthropic-ai/claude-agent-sdk')) as unknown as SessionApi
    cached = typeof mod.listSessions === 'function' ? mod : null
  } catch {
    cached = null
  }
  return cached
}

export function __setSessionApiForTest(api: SessionApi | null | undefined): void {
  cached = api
}


export async function listClaudeSessions(cwd: string, limit: number): Promise<ExternalSessionSummary[]> {
  const sdk = await sessionApi()
  if (!sdk?.listSessions) throw new Error(UNSUPPORTED)
  const rows = await sdk.listSessions({ dir: cwd, limit, includeProgrammatic: true })
  if (!Array.isArray(rows)) return []
  const out: ExternalSessionSummary[] = []
  for (const r of rows) {
    const id = trimmed(r?.sessionId)
    if (!id) continue
    out.push({
      externalId: id,
      title:
        [r.customTitle, r.summary, r.firstPrompt]
          .map((c) => (typeof c === 'string' ? cleanTitle(c) : ''))
          .find((c) => c.length > 0) ?? 'Untitled session',
      updatedAt: finite(r.lastModified) ?? Date.now(),
      createdAt: finite(r.createdAt),
      branch: trimmed(r.gitBranch),
    })
  }
  return out
}

const COMPACT_SUMMARY = /^This session is being continued from a previous conversation that ran out of context\./

export async function readClaudeHistory(
  externalId: string,
  cwd: string,
  limit: number,
): Promise<HistoryMessage[]> {
  const sdk = await sessionApi()
  if (!sdk?.getSessionMessages) throw new Error(UNSUPPORTED)
  const rows = await sdk.getSessionMessages(externalId, { dir: cwd, includeSystemMessages: true })
  if (!Array.isArray(rows)) return []
  const out: HistoryMessage[] = []
  const agents = new Set<string>()
  const notes = new ProgressNotes()
  let boundary: string | undefined
  for (const r of rows) {
    try {
      const message = readableMessage(r?.message)
      if (r?.type === 'system') boundary = trimmed(r.uuid)
      else if (r?.type === 'assistant' && !isStandIn(r.message)) out.push(...assistantLines(message, agents, notes))
      else if (r?.type === 'user') {
        const sent = isInputId(r.uuid) && (r.isQueuedCommand === true ? { midTurn: String(r.uuid) } : true)
        out.push(...userLines(message, agents, { id: trimmed(r.uuid), boundary, sent, cli: !sent && writtenByTheCli(r) }))
      }
    } catch (err) {
      console.error(`[claude] a transcript row was skipped on read-back: ${(err as Error).message}`)
    }
  }
  return lastLines(out, limit)
}

function writtenByTheCli(row: SdkSessionMessage): boolean {
  return isObj(row.origin) && row.origin.kind !== 'human'
}

function isStandIn(message: unknown): boolean {
  return asObj(message).model === '<synthetic>' && userText(message) === 'No response requested.'
}

function readableMessage(message: unknown): AssistantBody {
  if (typeof message === 'string') return { content: [{ type: 'text', text: message }] }
  if (!isObj(message)) return { content: [] }
  return { content: blocksOf(message.content), id: message.id, usage: isObj(message.usage) ? message.usage : undefined }
}

function assistantLines(message: AssistantBody, agents: Set<string>, notes: ProgressNotes): HistoryMessage[] {
  const out: HistoryMessage[] = []
  const events = assistantEvents({ message }, HISTORY_SESSION, { notes })
  for (const e of events) {
    if (e.type === 'message_delta' && e.text.trim()) out.push({ role: 'assistant', text: e.text.trim(), id: trimmed(message.id) })
    else out.push(...historyEvents([e]))
    if (e.type === 'tool_call' && launchesSubagent(e.summary.tool)) agents.add(e.callId)
  }
  return out
}

const FOR_THE_MODEL = /^(Async agent launched successfully|\[Subagent hand-back\])/

export const AGENT_REPORT_NOT_RECORDED = "the agent's report is not in this record"

function agentResult(e: Extract<NormalizedEvent, { type: 'tool_result' }>, agents: ReadonlySet<string>): NormalizedEvent {
  if (!agents.has(e.callId) && !FOR_THE_MODEL.test(e.output ?? e.summary)) return e
  return toolResultEvent(HISTORY_SESSION, e.callId, e.ok, '', AGENT_REPORT_NOT_RECORDED)
}

const INTERRUPT_LINE = /^\[Request interrupted by user( for tool use)?\]$/

type UserRow = { id: string | undefined; boundary: string | undefined; sent: boolean | { midTurn: string }; cli: boolean }

function userLines(message: AssistantBody, agents: ReadonlySet<string>, { id, boundary, sent, cli }: UserRow): HistoryMessage[] {
  const raw = userText(message)
  if (COMPACT_SUMMARY.test(raw)) return [{ role: 'system', event: { type: 'compaction', sessionId: HISTORY_SESSION, id: boundary, failed: false } }]
  const text = cli || INTERRUPT_LINE.test(raw) ? '' : stripInjectedBlocks(raw)
  const note = isCentraluNote(text)
  if (note && !sent) console.error("[claude] Centralu's Continue note is in the transcript without the input id Centralu gave it: this CLI does not keep it. The catch-up recognises the note by its text")
  const out: HistoryMessage[] = text ? [{ role: 'user', text, id, ...(sent || note ? { sent: sent || true } : {}) }] : []
  const events = userEvents({ message }, HISTORY_SESSION)
  out.push(...historyEvents(events.map((e) => (e.type === 'tool_result' ? agentResult(e, agents) : e))))
  return out
}

function userText(message: unknown): string {
  if (typeof message === 'string') return message.trim()
  const content = asObj(message).content
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const b of content) {
    const block = asObj(b)
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n\n').trim()
}

export async function deleteClaudeSession(externalId: string, cwd: string): Promise<void> {
  const sdk = await sessionApi()
  if (!sdk?.deleteSession) throw new Error(UNSUPPORTED)
  await sdk.deleteSession(externalId, { dir: cwd }).catch((e: Error) => {
    if (!e.message.startsWith(`Session ${externalId} not found`)) throw e
    return deleteWhereverItIs(externalId, e)
  })
}
