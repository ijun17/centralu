import { asObj, str } from '../../kernel/json-value.js'
import { type NormalizedEvent } from '@cc/protocol'
import { noticeWords } from './notices.js'
import { paramsOf, type Loose } from './params.js'
import type { ThreadSettings } from './generated/v2/ThreadSettings.js'

export type CodexThreadSettings = { model: string | null; effort: string | null; serviceTier: string | null }

export function threadSettingsOf(res: Record<string, unknown> | undefined): CodexThreadSettings | null {
  if (!res) return null
  const thread = asObj(res.thread)
  const model = str(res.model) || str(thread.model)
  if (!model) return null
  return {
    model,
    effort: str(res.reasoningEffort) || str(thread.reasoningEffort) || null,
    serviceTier: str(res.serviceTier) || null,
  }
}

export function threadSettingsChanged(
  sessionId: string,
  before: CodexThreadSettings | null,
  params: unknown,
  launched: { model: string | null; effort: string | null; verbosity: string | null; serviceTier: string | null },
): { next: CodexThreadSettings | null; events: NormalizedEvent[] } {
  const s: Loose<ThreadSettings> = asObj(paramsOf({ params }, 'thread/settings/updated').threadSettings)
  const next: CodexThreadSettings = {
    model: str(s.model) || null,
    effort: str(s.effort) || null,
    serviceTier: str(s.serviceTier) || null,
  }
  if (!next.model) return { next: before, events: [] }
  if (!before) return { next, events: [] }
  const words = { model: 'model', effort: 'effort', serviceTier: 'speed' } as const
  const changed = (Object.keys(words) as (keyof CodexThreadSettings)[]).filter((k) => next[k] !== before[k])
  if (changed.length === 0) return { next, events: [] }
  const what = changed.map((k) => `${words[k]} ${before[k] ?? 'default'} → ${next[k] ?? 'default'}`).join(' · ')
  return {
    next,
    events: [
      { type: 'notice', sessionId, level: 'warning', text: `This thread's settings were changed outside Centralu: ${what}`, ...noticeWords('settings', '') },
      {
        type: 'settings_changed',
        sessionId,
        model: changed.includes('model') ? next.model : launched.model,
        effort: changed.includes('effort') ? next.effort : launched.effort,
        verbosity: launched.verbosity,
        serviceTier: changed.includes('serviceTier') ? next.serviceTier : launched.serviceTier,
        by: 'tool',
      },
    ],
  }
}

export function reconcileOpenedThread(
  sessionId: string,
  answered: CodexThreadSettings | null,
  recorded: { model: string | null; effort: string | null },
): { notice?: NormalizedEvent; settings?: { model: string; effort: string | null } } {
  if (!answered?.model || answered.model === recorded.model) return {}
  return {
    ...(recorded.model
      ? {
          notice: {
            type: 'notice' as const,
            sessionId,
            level: 'warning' as const,
            text: `Codex runs this thread with ${answered.model}, not the ${recorded.model} this session was set to; the session now shows ${answered.model}`,
            ...noticeWords('settings', ''),
          },
        }
      : {}),
    settings: { model: answered.model, effort: recorded.effort ?? answered.effort },
  }
}
