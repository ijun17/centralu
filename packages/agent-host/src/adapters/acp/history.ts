import type { NormalizedEvent } from '@cc/protocol'
import type { HistoryMessage } from '../contract.js'
import { HISTORY_SESSION, historyEvents, lastLines } from '../history-events.js'
import { stripInjectedBlocks } from '../history-text.js'
import { isCentraluNote } from '../input-receipts.js'
import { AcpNormalizer } from './normalize.js'
import { readToolCall, type AcpToolShape } from './profile.js'
import { blockText, type SessionUpdate } from './wire.js'

/** The lines a live session keeps of its load's replay: as many as the host's catch-up reads (`SYNC_LIMIT`, external-conversations.ts) */
export const KEPT_REPLAY_LINES = 600

/** What a call the replay started and never ended reads as: the record kept no end of it, and a card must not spin */
const NO_END = 'the conversation’s record holds no end of this call'

/**
 * A conversation as `session/load` replays it, read back as the lines an import stores (#2479), for every ACP tool: the
 * person's words, the agent's, and its tool calls and compactions as the live normalizer makes them, so each card reads as
 * it did live (#843). Thinking, plans and images are left out, as from the Codex import (`historyEvents`).
 */
export class ReplayedHistory {
  private readonly lines: HistoryMessage[] = []
  private readonly normalizer: AcpNormalizer
  /** The person's line and the agent's being said, chunk by chunk; the person's by its message id, when the agent gives one */
  private user: { text: string; id: string | undefined } | null = null
  private agent = ''

  constructor(
    label: string,
    private readonly shape?: Pick<AcpToolShape, 'readCall'>,
  ) {
    this.normalizer = new AcpNormalizer(HISTORY_SESSION, label)
  }

  add(u: SessionUpdate): void {
    if (u.sessionUpdate === 'user_message_chunk') {
      // A line of the person's starts a turn: what the agent said before it, and its calls left open, end there
      let user = this.user
      if (user === null || (u.messageId !== undefined && user.id !== undefined && u.messageId !== user.id)) {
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

  /** The newest `limit` lines that count, with the calls among them (`lastLines`, as the Codex import cuts) */
  read(limit: number): HistoryMessage[] {
    this.endUser()
    this.take(this.normalizer.endTurn(NO_END))
    this.endAgent()
    return lastLines(this.lines, limit)
  }

  /** The agent's text joins its line; a call or a compaction ends that line and is a line of its own */
  private take(events: readonly NormalizedEvent[]): void {
    for (const e of events) {
      if (e.type === 'message_delta') {
        this.agent += e.text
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
    const text = stripInjectedBlocks(this.user.text)
    this.user = null
    // The tool keeps no id of Centralu's: its own Continue note is known by its words (as in the Codex import, #1626)
    if (text) this.lines.push({ role: 'user', text, ...(isCentraluNote(text) ? { sent: true as const } : {}) })
  }

  private endAgent(): void {
    const text = this.agent.trim()
    this.agent = ''
    if (text) this.lines.push({ role: 'assistant', text })
  }
}
