import type { EventSink } from '../contract.js'
import { centraluInputId } from '../input-receipts.js'
import type { ClaudeInput } from './sdk-query.js'

const REFRESH_RACE = /another Claude Code process is refreshing/i

export type RaceMsg = { type?: string; subtype?: unknown; is_error?: unknown; result?: unknown; errors?: unknown; message?: { content?: unknown } }

function refreshRaceText(m: RaceMsg): string | null {
  const texts: string[] = []
  if (typeof m.result === 'string') texts.push(m.result)
  if (Array.isArray(m.errors)) texts.push(...m.errors.filter((x): x is string => typeof x === 'string'))
  if (m.type === 'assistant' && Array.isArray(m.message?.content)) {
    for (const b of m.message.content as { type?: string; text?: unknown }[]) if (b?.type === 'text' && typeof b.text === 'string') texts.push(b.text)
  }
  return texts.find((t) => REFRESH_RACE.test(t)) ?? null
}

export type RaceRetryHost = {
  readonly sessionId: string
  emit: EventSink
  closed(): boolean
  retryDelay(): number
  resend(texts: ClaudeInput[]): void
}

export class ClaudeRaceRetry {
  private inTurn: ClaudeInput[] = []
  private raceRetried = false
  private raceSeen: string | null = null
  private retry: { timer: ReturnType<typeof setTimeout>; texts: ClaudeInput[] } | null = null
  private readonly sentAs = new Map<string, string>()

  constructor(private readonly host: RaceRetryHost) {}

  read(input: ClaudeInput): void {
    this.inTurn.push(input)
  }

  seen(msg: RaceMsg): void {
    this.raceSeen ??= refreshRaceText(msg)
  }

  get held(): readonly ClaudeInput[] {
    return this.retry?.texts ?? []
  }

  get sentAgain(): boolean {
    return this.raceRetried
  }

  afterResult(result: RaceMsg): boolean {
    const sent = this.inTurn.splice(0)
    const seen = this.raceSeen
    this.raceSeen = null
    const failed = result.is_error === true || result.subtype !== 'success'
    const race = failed ? (refreshRaceText(result) ?? seen) : null
    if (!race) {
      this.raceRetried = false
      return false
    }
    if (this.raceRetried || sent.length === 0 || this.host.closed()) {
      this.raceRetried = false
      return false
    }
    this.raceRetried = true
    const delay = Math.max(0, this.host.retryDelay())
    this.host.emit({
      type: 'notice',
      sessionId: this.host.sessionId,
      level: 'info',
      from: 'Claude Code',
      label: 'sign-in refresh',
      audience: 'centralu',
      text: race,
      summary: `Nothing to do: Claude Code's sign-in was being refreshed by another Claude Code process at the same moment. Centralu sends the message again in ${Math.max(1, Math.round(delay / 1000))} s.`,
    })
    const timer = setTimeout(() => {
      this.retry = null
      if (this.host.closed()) return
      this.host.resend(sent.map((input) => {
        const sentAs = centraluInputId()
        this.sentAs.set(sentAs, input.uuid)
        return { ...input, sentAs }
      }))
    }, delay)
    this.retry = { timer, texts: sent }
    return true
  }

  ownId(id: string): string {
    return this.sentAs.get(id) ?? id
  }

  ownIds<M extends { type?: unknown; user_message_uuid?: unknown; user_message_uuids?: unknown }>(m: M): M {
    if (this.sentAs.size === 0) return m
    const own = (id: unknown) => (typeof id === 'string' ? this.ownId(id) : id)
    const listed: unknown[] = Array.isArray(m.user_message_uuids) ? m.user_message_uuids : []
    const read = {
      ...m,
      ...(m.user_message_uuid !== undefined ? { user_message_uuid: own(m.user_message_uuid) } : {}),
      ...(Array.isArray(m.user_message_uuids) ? { user_message_uuids: listed.map(own) } : {}),
    }
    if (m.type === 'result') for (const id of [m.user_message_uuid, ...listed]) if (typeof id === 'string') this.sentAs.delete(id)
    return read
  }

  cancel(): number {
    if (!this.retry) return 0
    clearTimeout(this.retry.timer)
    const n = this.retry.texts.length
    this.retry = null
    return n
  }

  dropNotes(): void {
    if (!this.retry) return
    const texts = this.retry.texts
    texts.splice(0, texts.length, ...texts.filter((input) => !input.parentNote))
    if (!texts.length) this.cancel()
  }
}
