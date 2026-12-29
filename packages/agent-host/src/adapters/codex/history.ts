import type { ExternalSessionSummary, HistoryMessage } from '../contract.js'
import { finite, trimmed } from '../../kernel/json-value.js'
import { countsAsLine, HISTORY_SESSION, historyEvents, lastLines } from '../history-events.js'
import { cleanTitle, stripInjectedBlocks } from '../history-text.js'
import { isCentraluNote } from '../input-receipts.js'
import { normalizeNotification } from './normalize.js'
import { folderForms } from './launch-config.js'
import { withCodexClient } from './short-lived.js'

export const UNSUPPORTED =
  'The installed Codex does not support listing past sessions (update codex)'

export function isUnknownMethod(err: unknown): boolean {
  const m = (err as Error | null)?.message ?? ''
  return /-32601|method not found|unknown method|unsupported method|not supported/i.test(m)
}

const ms = (sec: unknown): number | undefined => {
  const n = finite(sec)
  return n === undefined ? undefined : Math.round(n * 1000)
}

const isList = (v: unknown): v is unknown[] => Array.isArray(v)

export async function listCodexThreads(
  cwd: string,
  limit: number,
  command: string,
): Promise<ExternalSessionSummary[]> {
  return withCodexClient({ cwd, command }, async (client) => {
    const rows: unknown[] = []
    for (const form of folderForms(cwd)) {
      let res: { data?: unknown }
      try {
        res = await client.request<{ data?: unknown }>('thread/list', {
          cwd: form,
          limit,
          sortKey: 'updated_at',
          sortDirection: 'desc',
        })
      } catch (err) {
        throw isUnknownMethod(err) ? new Error(UNSUPPORTED) : err
      }
      if (isList(res?.data)) rows.push(...res.data)
    }
    return threadListToSummaries(rows, cwd)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
  })
}

export async function readCodexHistory(
  externalId: string,
  cwd: string,
  limit: number,
  command: string,
): Promise<HistoryMessage[]> {
  return withCodexClient({ cwd, command }, (client) => readThreadHistory((method, params) => client.request(method, params), externalId, limit))
}

export const HISTORY_PAGE_TURNS = 5

const NOT_MATERIALIZED = /unavailable before first user message|not materialized yet/i

export async function readThreadHistory(
  request: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  threadId: string,
  limit: number,
): Promise<HistoryMessage[]> {
  const pages: HistoryMessage[][] = []
  let lines = 0
  let cursor: string | null = null
  try {
    do {
      const page = (await request('thread/turns/list', {
        threadId,
        limit: HISTORY_PAGE_TURNS,
        sortDirection: 'desc',
        itemsView: 'full',
        ...(cursor ? { cursor } : {}),
      })) as { data?: unknown; nextCursor?: unknown } | undefined
      const turns = Array.isArray(page?.data) ? page.data : []
      const pageLines = turnLines([...turns].reverse())
      pages.push(pageLines)
      lines += pageLines.filter(countsAsLine).length
      cursor = typeof page?.nextCursor === 'string' && page.nextCursor && turns.length > 0 ? page.nextCursor : null
    } while (cursor && lines < limit)
  } catch (err) {
    if (NOT_MATERIALIZED.test((err as Error | null)?.message ?? '')) return []
    if (!isUnknownMethod(err)) throw err
    return readWholeThread(request, threadId, limit)
  }
  return lastLines(pages.reverse().flat(), limit)
}

async function readWholeThread(
  request: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  threadId: string,
  limit: number,
): Promise<HistoryMessage[]> {
  let res: { thread?: unknown } | undefined
  try {
    res = (await request('thread/read', { threadId, includeTurns: true })) as { thread?: unknown } | undefined
  } catch (err) {
    if (NOT_MATERIALIZED.test((err as Error | null)?.message ?? '')) return []
    throw isUnknownMethod(err) ? new Error(UNSUPPORTED) : err
  }
  const thread = (res?.thread ?? {}) as Record<string, unknown>
  return turnsToHistory(thread.turns, limit)
}

export function threadListToSummaries(data: unknown, cwd: string): ExternalSessionSummary[] {
  const rows = Array.isArray(data) ? data : []
  const out: ExternalSessionSummary[] = []
  const forms = new Set(folderForms(cwd))
  const seen = new Set<string>()
  for (const r of rows) {
    const row = (r ?? {}) as Record<string, unknown>
    const id = trimmed(row.id)
    if (!id || seen.has(id)) continue
    const at = trimmed(row.cwd)
    if (at && !folderForms(at).some((f) => forms.has(f))) continue
    seen.add(id)
    out.push({
      externalId: id,
      title: cleanTitle(trimmed(row.preview) ?? '') || 'Untitled session',
      updatedAt: ms(row.updatedAt) ?? ms(row.recencyAt) ?? Date.now(),
      createdAt: ms(row.createdAt),
    })
  }
  return out
}

export function turnsToHistory(turns: unknown, limit: number): HistoryMessage[] {
  return lastLines(turnLines(turns), limit)
}

function turnLines(turns: unknown): HistoryMessage[] {
  const list = Array.isArray(turns) ? turns : []
  const out: HistoryMessage[] = []
  for (const t of list) {
    const turn = (t ?? {}) as Record<string, unknown>
    const at = ms(turn.startedAt)
    const items = Array.isArray(turn.items) ? turn.items : []
    for (const i of items) out.push(...itemToMessages(i, at))
  }
  return out
}

function itemToMessages(item: unknown, ts?: number): HistoryMessage[] {
  const it = (item ?? {}) as Record<string, unknown>
  if (it.type === 'agentMessage') {
    const text = trimmed(it.text)
    return text ? [{ role: 'assistant', text, ts, id: trimmed(it.id) }] : []
  }
  if (it.type === 'userMessage') {
    const text = stripInjectedBlocks(userInputText(it.content))
    return text ? [{ role: 'user', text, ts, id: trimmed(it.clientId) ?? trimmed(it.id), ...(isCentraluNote(text) ? { sent: true as const } : {}) }] : []
  }
  const live = (method: string) => normalizeNotification(HISTORY_SESSION, { method, params: { item: it } })
  return historyEvents([...live('item/started'), ...live('item/completed')], ts)
}

function userInputText(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const c of content) {
    const block = (c ?? {}) as Record<string, unknown>
    const text = trimmed(block.text)
    if (text && (block.type === 'text' || block.type === 'input_text' || block.type === undefined)) {
      parts.push(text)
    }
  }
  return parts.join('\n\n').trim()
}
