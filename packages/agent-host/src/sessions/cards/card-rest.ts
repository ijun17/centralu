import { isInTurn, needsAnswer, nextStateFor, SessionState, type NormalizedEvent } from '@cc/protocol'
import { parseJson } from '../../kernel/json.js'
import { asObj } from '../../kernel/json-value.js'

export class CardRests {
  private rests = new Map<string, SessionState>()
  private asked = new Map<string, number>()

  constructor(
    private readonly record: RestRecord | null = null,
    private readonly now: () => number = () => Date.now(),
  ) {}

  restore(keep: (sessionId: string) => boolean): void {
    const saved = this.record?.load() ?? {}
    for (const [id, rest] of Object.entries(saved)) {
      const parsed = SessionState.safeParse(rest)
      if (parsed.success && keep(id)) this.rests.set(id, parsed.data)
    }
    if (Object.keys(saved).length !== this.rests.size) this.write()
  }

  turnAsked(sessionId: string): void {
    this.asked.set(sessionId, this.now())
    this.drop(sessionId)
  }

  note(e: NormalizedEvent, sessionId: string, before: SessionState): void {
    if (e.type === 'approval_request' || e.type === 'question_request') {
      if (!isInTurn(before) && !this.turnPending(sessionId) && !this.rests.has(sessionId)) {
        this.rests.set(sessionId, before)
        this.write()
      }
      return
    }
    if (e.type !== 'approval_resolved' && e.type !== 'question_resolved' && nextStateFor(e) !== null) this.forget(sessionId)
  }

  resting(sessionId: string): boolean {
    return this.rests.has(sessionId)
  }

  restAfter(
    e: NormalizedEvent,
    s: { id: string; state: SessionState; pendingApproval: unknown; pendingQuestions: readonly unknown[] },
  ): SessionState | null {
    if (e.type !== 'approval_resolved' && e.type !== 'question_resolved') return null
    if (needsAnswer(s)) return null
    const rest = this.rests.get(s.id)
    this.drop(s.id)
    return rest !== undefined && s.state === 'working' ? rest : null
  }

  forget(sessionId: string): void {
    this.drop(sessionId)
    this.asked.delete(sessionId)
  }

  private turnPending(sessionId: string): boolean {
    const at = this.asked.get(sessionId)
    if (at === undefined) return false
    if (this.now() - at < ASK_WINDOW_MS) return true
    this.asked.delete(sessionId)
    return false
  }

  private drop(sessionId: string): void {
    if (this.rests.delete(sessionId)) this.write()
  }

  private write(): void {
    this.record?.save(Object.fromEntries(this.rests))
  }
}

export const ASK_WINDOW_MS = 60_000

export type RestRecord = { load(): Record<string, unknown>; save(rests: Record<string, SessionState>): void }

export const CARD_RESTS_KEY = 'card_rests'

export function appSettingRests(settings: { appSetting(key: string): string | null; setAppSetting(key: string, value: string): void; deleteAppSetting(key: string): void }): RestRecord {
  return {
    load: () => asObj(parseJson(settings.appSetting(CARD_RESTS_KEY))),
    save: (rests) => (Object.keys(rests).length ? settings.setAppSetting(CARD_RESTS_KEY, JSON.stringify(rests)) : settings.deleteAppSetting(CARD_RESTS_KEY)),
  }
}
