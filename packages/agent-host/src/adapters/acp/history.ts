import type { NormalizedEvent } from '@cc/protocol'
import type { HistoryMessage } from '../contract.js'
import { HISTORY_SESSION, historyEvents, lastLines } from '../history-events.js'
import { stripInjectedBlocks } from '../history-text.js'
import { isCentraluNote } from '../input-receipts.js'
import { AcpNormalizer } from './normalize.js'
import { readToolCall, type AcpToolShape } from './profile.js'
import { blockText, type SessionUpdate } from './wire.js'

export const KEPT_REPLAY_LINES = 600

const NO_END = 'the conversation’s record holds no end of this call'

export class ReplayedHistory {
  private readonly lines: HistoryMessage[] = []
  private readonly normalizer: AcpNormalizer
  private user: { text: string; id: string | undefined } | null = null
  private agent: { text: string; id: string | undefined } = { text: '', id: undefined }

  constructor(private readonly shape?: Pick<AcpToolShape, 'readCall' | 'mcpCallOf'>) {
    this.normalizer = new AcpNormalizer(HISTORY_SESSION, shape?.mcpCallOf)
  }

  add(u: SessionUpdate): void {
    if (u.sessionUpdate === 'user_message_chunk') {
      let user = this.user
      if (user === null || u.messageId === undefined || u.messageId !== user.id) {
        this.endUser()
        this.take(this.normalizer.endTurn(NO_END))
        this.endAgent()
        user = this.user = { text: '', id: u.messageId }
      }
      user.text += blockText(u.content)
      return
    }
    this.endUser()
    this.take(this.normalizer.update(u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update' ? readToolCall(this.shape, u) : u))
  }

  read(limit: number): HistoryMessage[] {
    this.endUser()
    this.take(this.normalizer.endTurn(NO_END))
    this.endAgent()
    return lastLines(this.lines, limit)
  }

  private take(events: readonly NormalizedEvent[]): void {
    for (const e of events) {
      if (e.type === 'message_delta') {
        if (e.messageId !== this.agent.id) this.endAgent()
        this.agent = { text: this.agent.text + e.text, id: e.messageId }
        continue
      }
      const kept = historyEvents([e])
      if (kept.length === 0) continue
      this.endAgent()
      this.lines.push(...kept)
    }
  }

  private endUser(): void {
    if (!this.user) return
    const { id } = this.user
    const text = stripInjectedBlocks(this.user.text)
    this.user = null
    if (text) this.lines.push({ role: 'user', text, id, ...(isCentraluNote(text) ? { sent: true as const } : {}) })
  }

  private endAgent(): void {
    const { id } = this.agent
    const text = this.agent.text.trim()
    this.agent = { text: '', id: undefined }
    if (text) this.lines.push({ role: 'assistant', text, id })
  }
}
